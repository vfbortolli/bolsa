from datetime import datetime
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
IRRF_PATTERN = re.compile(rf"^({AMOUNT_PATTERN})\s*I\.R\.R\.F\.", re.IGNORECASE)
SYMBOL_PATTERN = re.compile(r"\b[A-Z]{4}\d{1,2}\b")
# Classes que aparecem na especificação das notas logo após o nome do pregão.
CLASSES = {"ON", "PN", "PNA", "PNB", "UNT", "CI"}
# Nome de pregão exato + classe -> ticker. Ativos sem ticker explícito na nota
# precisam estar aqui; a classe evita confundir ON com PN.
TICKERS_POR_NOME = {
    ("PETROBRAS", "ON"): "PETR3",
    ("PETROBRAS", "PN"): "PETR4",
    ("BRASIL", "ON"): "BBAS3",
    ("BRADESCO", "ON"): "BBDC3",
    ("BRADESCO", "PN"): "BBDC4",
    ("ITAUUNIBANCO", "ON"): "ITUB3",
    ("ITAUUNIBANCO", "PN"): "ITUB4",
    ("TAESA", "ON"): "TAEE3",
    ("TAESA", "PN"): "TAEE4",
    ("TAESA", "UNT"): "TAEE11",
    ("VALE", "ON"): "VALE3",
    ("COPEL", "ON"): "CPLE3",
    ("COPEL", "PNB"): "CPLE6",
    ("ISHARES BOVA", "CI"): "BOVA11",
    ("ISHARE SP500", "CI"): "IVVB11",
    ("TREND OURO", "CI"): "GOLD11",
}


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

    # O primeiro termo é o mercado (VISTA, FRACIONARIO); o nome vai até a classe.
    termos = _normalizar_texto(especificacao).split()[1:]
    indice_classe = next((i for i, termo in enumerate(termos) if termo in CLASSES), None)
    if indice_classe:
        chave = (" ".join(termos[:indice_classe]), termos[indice_classe])
        if chave in TICKERS_POR_NOME:
            return TICKERS_POR_NOME[chave]

    raise ErroNota(f"Não reconheci o ticker da operação: {' '.join(especificacao.split())}.")


def _extrair_grupos(nome_arquivo, texto):
    grupos = []
    operacoes = []
    data_operacao = None
    irrf_nota = Decimal("0")

    def finalizar(valor_liquidacao, debito_credito):
        nonlocal operacoes, irrf_nota
        if data_operacao is None:
            raise ErroNota(f"Não encontrei a data das operações na nota {nome_arquivo}.")
        valor_operado_assinado = sum(
            (operacao["valor"] if operacao["lado"] == "C" else -operacao["valor"] for operacao in operacoes),
            Decimal("0"),
        )
        valor_liquidacao_assinado = valor_liquidacao if debito_credito == "D" else -valor_liquidacao
        # Custos = o que a liquidação difere do valor negociado. Um valor negativo
        # indica leitura errada da nota, e não um custo.
        custos_totais = valor_liquidacao_assinado - valor_operado_assinado
        if custos_totais < 0:
            raise ErroNota(
                f"A liquidação da nota {nome_arquivo} de {data_operacao.strftime('%d/%m/%Y')} "
                "é incompatível com as operações; confira a nota."
            )
        valor_total_operado = sum((operacao["valor"] for operacao in operacoes), Decimal("0"))
        valor_vendido = sum((operacao["valor"] for operacao in operacoes if operacao["lado"] == "V"), Decimal("0"))
        # O IRRF ("dedo-duro") incide sobre vendas e já foi descontado da liquidação:
        # sai dos custos e fica separado para compensação na apuração.
        irrf = irrf_nota if valor_vendido > 0 else Decimal("0")
        if irrf > custos_totais:
            raise ErroNota(f"O IRRF da nota {nome_arquivo} é maior que a diferença da liquidação; confira a nota.")
        taxas = custos_totais - irrf
        for operacao in operacoes:
            operacao["custos"] = taxas * operacao["valor"] / valor_total_operado
            operacao["irrf"] = irrf * operacao["valor"] / valor_vendido if operacao["lado"] == "V" else Decimal("0")
            operacao["data"] = data_operacao
        grupos.extend(operacoes)
        operacoes = []
        irrf_nota = Decimal("0")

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

        irrf_linha = IRRF_PATTERN.match(linha)
        if irrf_linha and operacoes:
            irrf_nota = _decimal_brasileiro(irrf_linha.group(1))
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

    # Na mesma data, compras antes de vendas: a ordem entre notas diferentes do
    # mesmo dia não é conhecida, e vender antes de comprar acusaria falta de posição.
    operacoes.sort(key=lambda operacao: (operacao["data"], operacao["lado"] != "C"))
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
            "irrf": float(operacao["irrf"]),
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
        # Arquivos distintos com o mesmo nome não podem sobrescrever um ao outro.
        chave = nome_arquivo
        repeticao = 1
        while chave in textos:
            repeticao += 1
            chave = f"{nome_arquivo} ({repeticao})"
        textos[chave] = texto

    if not textos:
        raise ErroNota("Selecione ao menos uma nota PDF.")
    resultado = processar_textos_notas(textos)
    resultado["notesCount"] = len(textos)
    return resultado
