from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO
import re
import unicodedata

from pypdf import PdfReader
from pypdf.errors import PdfReadError


AMOUNT_PATTERN = r"(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2}"
TRADE_PATTERN = re.compile(
    rf"^1-BOVESPA\s+([CV])\s+(.*?)\s+(\d+)\s+({AMOUNT_PATTERN})\s+({AMOUNT_PATTERN})\s+([DC])$"
)
DATE_PATTERN = re.compile(r"^\d{2}/\d{2}/\d{4}$")
SETTLEMENT_PATTERN = re.compile(rf"({AMOUNT_PATTERN})\s*L\S*quido\s+para\b.*\s([DC])$", re.IGNORECASE)
SYMBOL_PATTERN = re.compile(r"\b[A-Z]{4}\d{2}\b")


class ErroNota(ValueError):
    pass


def _decimal_brasileiro(valor):
    try:
        return Decimal(valor.replace(".", "").replace(",", "."))
    except InvalidOperation as error:
        raise ErroNota(f"Valor monetário inválido na nota: {valor}.") from error


def _normalizar_texto(valor):
    return "".join(
        caractere
        for caractere in unicodedata.normalize("NFKD", valor.upper())
        if not unicodedata.combining(caractere)
    )


def _ticker_da_especificacao(especificacao):
    ticker_explicito = SYMBOL_PATTERN.search(especificacao)
    if ticker_explicito:
        return ticker_explicito.group()

    descricao = _normalizar_texto(especificacao)
    aliases = (
        ("ISHARES BOVA", "BOVA11"),
        ("ISHARE SP500", "IVVB11"),
        ("PETROBRAS", "PETR3"),
        ("BRASIL", "BBAS3"),
        ("BRADESCO", "BBDC3"),
        ("ITAUUNIBANCO", "ITUB4"),
        ("TAESA", "TAEE11"),
        ("TREND OURO", "GOLD11"),
        ("VALE", "VALE3"),
    )
    for nome, ticker in aliases:
        if nome in descricao:
            return ticker
    if "COPEL" in descricao:
        return "CPLE6" if "PNB" in descricao else "CPLE3"

    raise ErroNota(f"Não reconheci o ticker da operação: {especificacao.strip()}.")


def _extrair_grupos(nome_arquivo, texto):
    grupos = []
    operacoes = []
    data_operacao = None

    def finalizar(valor_liquidacao, debito_credito):
        nonlocal operacoes
        if data_operacao is None:
            raise ErroNota(f"Não encontrei a data das operações na nota {nome_arquivo}.")
        valor_operado_assinado = sum(
            (operacao["valor"] if operacao["lado"] == "C" else -operacao["valor"] for operacao in operacoes),
            Decimal("0"),
        )
        valor_liquidacao_assinado = valor_liquidacao if debito_credito == "D" else -valor_liquidacao
        custos_totais = abs(valor_liquidacao_assinado - valor_operado_assinado)
        valor_total_operado = sum((operacao["valor"] for operacao in operacoes), Decimal("0"))
        for operacao in operacoes:
            operacao["custos"] = custos_totais * operacao["valor"] / valor_total_operado
            operacao["data"] = data_operacao
        grupos.extend(operacoes)
        operacoes = []

    linhas = [linha.strip() for linha in texto.splitlines() if linha.strip()]
    for linha in linhas:
        if DATE_PATTERN.fullmatch(linha):
            try:
                data_operacao = datetime.strptime(linha, "%d/%m/%Y").date()
            except ValueError as error:
                raise ErroNota(f"Data inválida na nota {nome_arquivo}: {linha}.") from error

        if linha.startswith("1-BOVESPA"):
            match = TRADE_PATTERN.fullmatch(linha)
            if not match:
                raise ErroNota(f"Não consegui interpretar uma operação na nota {nome_arquivo}: {linha}.")
            lado, especificacao, quantidade, preco, valor, debito_credito = match.groups()
            quantidade_decimal = Decimal(quantidade)
            preco_decimal = _decimal_brasileiro(preco)
            valor_decimal = _decimal_brasileiro(valor)
            if quantidade_decimal <= 0 or preco_decimal <= 0 or valor_decimal <= 0:
                raise ErroNota(f"Quantidade ou valor não positivo na nota {nome_arquivo}.")
            if (lado == "C" and debito_credito != "D") or (lado == "V" and debito_credito != "C"):
                raise ErroNota(f"O débito/crédito não confere com a operação na nota {nome_arquivo}.")
            if abs(quantidade_decimal * preco_decimal - valor_decimal) > Decimal("0.02"):
                raise ErroNota(f"A quantidade e o valor da operação não conferem na nota {nome_arquivo}.")
            operacoes.append({
                "ticker": _ticker_da_especificacao(especificacao),
                "mercado": especificacao.split()[0].upper(),
                "lado": lado,
                "quantidade": quantidade_decimal,
                "preco": preco_decimal,
                "valor": valor_decimal,
            })
            continue

        liquidacao = SETTLEMENT_PATTERN.search(linha)
        if liquidacao and operacoes:
            valor, debito_credito = liquidacao.groups()
            finalizar(_decimal_brasileiro(valor), debito_credito.upper())

    if operacoes:
        raise ErroNota(f"Não encontrei a liquidação final das operações na nota {nome_arquivo}.")
    return grupos


def processar_textos_notas(textos):
    operacoes = []
    for nome_arquivo, texto in textos.items():
        operacoes.extend(_extrair_grupos(nome_arquivo, texto))

    if not operacoes:
        raise ErroNota("As notas não contêm operações de compra ou venda reconhecidas.")

    operacoes.sort(key=lambda operacao: operacao["data"])
    posicoes = {}
    custos_compra = Decimal("0")
    for operacao in operacoes:
        ticker = operacao["ticker"]
        atual = posicoes.get(ticker, {"quantidade": Decimal("0"), "custo": Decimal("0")})
        quantidade = operacao["quantidade"]
        if operacao["lado"] == "C":
            atual["quantidade"] += quantidade
            atual["custo"] += operacao["valor"] + operacao["custos"]
            custos_compra += operacao["custos"]
        else:
            if quantidade > atual["quantidade"]:
                raise ErroNota(
                    f"A venda de {ticker} em {operacao['data'].strftime('%d/%m/%Y')} "
                    "é maior que a quantidade comprada nas notas fornecidas."
                )
            if quantidade == atual["quantidade"]:
                atual["quantidade"] = Decimal("0")
                atual["custo"] = Decimal("0")
            else:
                custo_medio = atual["custo"] / atual["quantidade"]
                atual["quantidade"] -= quantidade
                atual["custo"] -= custo_medio * quantidade
        posicoes[ticker] = atual

    carteira = []
    for ticker, posicao in sorted(posicoes.items()):
        quantidade = posicao["quantidade"]
        if quantidade <= 0:
            continue
        carteira.append({
            "ativo": ticker,
            "precoMedio": float(posicao["custo"] / quantidade),
            "quantidade": int(quantidade) if quantidade == quantidade.to_integral_value() else float(quantidade),
            "origemPm": "notas XP",
        })

    datas = [operacao["data"] for operacao in operacoes]
    return {
        "positions": carteira,
        "trades": [{
            "date": operacao["data"].isoformat(),
            "ticker": operacao["ticker"],
            "market": operacao["mercado"],
            "side": operacao["lado"],
            "quantity": int(operacao["quantidade"]),
            "price": float(operacao["preco"]),
            "value": float(operacao["valor"]),
            "fees": float(operacao["custos"]),
        } for operacao in operacoes],
        "tradesCount": len(operacoes),
        "purchaseFees": float(custos_compra),
        "periodStart": min(datas).isoformat(),
        "periodEnd": max(datas).isoformat(),
    }


def processar_notas_pdf(arquivos):
    textos = {}
    hashes = set()
    for nome_arquivo, conteudo in arquivos:
        if not nome_arquivo.lower().endswith(".pdf") or not conteudo.startswith(b"%PDF-"):
            raise ErroNota(f"O arquivo {nome_arquivo} não é um PDF válido.")
        digest = sha256(conteudo).digest()
        if digest in hashes:
            raise ErroNota(f"O arquivo {nome_arquivo} duplica uma nota já selecionada.")
        hashes.add(digest)
        try:
            leitor = PdfReader(BytesIO(conteudo))
            if leitor.is_encrypted:
                raise ErroNota(f"A nota {nome_arquivo} está protegida por senha.")
            texto = "\n".join(pagina.extract_text() or "" for pagina in leitor.pages)
        except PdfReadError as error:
            raise ErroNota(f"Não foi possível ler o PDF {nome_arquivo}.") from error
        if not texto.strip():
            raise ErroNota(f"Não foi possível extrair texto da nota {nome_arquivo}.")
        textos[nome_arquivo] = texto

    if not textos:
        raise ErroNota("Selecione ao menos uma nota PDF.")
    resultado = processar_textos_notas(textos)
    resultado["notesCount"] = len(textos)
    return resultado
