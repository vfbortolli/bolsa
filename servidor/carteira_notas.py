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
# Parte BM&F da nota (futuros): "C WIN Z26 16/12/2026 1 165.570,00 DAY TRADE 32,80 C 1,00".
BMF_TRADE_START = re.compile(r"^[CV]\s+\S+\s+\S+\s+\d{2}/\d{2}/\d{4}\s")
BMF_TRADE_PATTERN = re.compile(
    rf"^([CV])\s+(\S+)\s+(\S+)\s+(\d{{2}}/\d{{2}}/\d{{4}})\s+(\d+)\s+({AMOUNT_PATTERN})\s+"
    rf"([A-Z][A-Z ]*?)\s+({AMOUNT_PATTERN})\s+([DC])\s+({AMOUNT_PATTERN})$"
)
# Valor do resumo BM&F, com D/C opcional depois de "|": "1,00 | D", "0,00|", "0,60".
BMF_VALUE_PATTERN = re.compile(rf"({AMOUNT_PATTERN})(?:\s*\|\s*([DC])(?![\w,]))?")
# Cabeçalhos do resumo BM&F; os valores ficam na linha seguinte, na mesma ordem.
BMF_RESUMO = {
    "VALOR DOS NEGOCIOS": ("venda_disponivel", "compra_disponivel", "venda_opcoes", "compra_opcoes", "valor_negocios"),
    "IRRF DAY TRADE": ("irrf", "irrf_day_trade", "taxa_operacional", "taxa_registro", "taxas_bmf"),
    "AJUSTE DAY TRADE": ("outros_custos", "impostos", "ajuste_posicao", "ajuste_day_trade", "custos_operacionais"),
    "TOTAL LIQUIDO DA NOTA": ("outros", "irrf_operacional", "total_conta_investimento", "total_conta_normal",
                              "total_liquido", "liquido_nota"),
}
TOLERANCIA = Decimal("0.01")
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


def _valores_resumo_bmf(nome_arquivo, linha, campos):
    valores = BMF_VALUE_PATTERN.findall(linha)
    if len(valores) != len(campos):
        raise ErroNota(f"Não consegui interpretar o resumo BM&F da nota {nome_arquivo}: {linha}.")
    # D é débito para o cliente (negativo); C ou sem indicação, crédito ou valor neutro.
    return {
        campo: -_decimal_brasileiro(valor) if debito_credito == "D" else _decimal_brasileiro(valor)
        for campo, (valor, debito_credito) in zip(campos, valores)
    }


def _extrair_day_trades(nome_arquivo, texto):
    """Extrai os day trades da parte BM&F (futuros), um registro por nota de pregão."""
    notas = []
    operacoes = []
    resumo = {}
    data_operacao = None
    linhas = [linha.strip() for linha in texto.splitlines() if linha.strip()]

    def finalizar():
        nonlocal operacoes, resumo
        if data_operacao is None:
            raise ErroNota(f"Não encontrei a data das operações BM&F na nota {nome_arquivo}.")
        faltando = [cabecalho for cabecalho in BMF_RESUMO if cabecalho not in resumo]
        if faltando:
            raise ErroNota(f"O resumo BM&F da nota {nome_arquivo} está incompleto; confira a nota.")
        valores = {campo: valor for grupo in resumo.values() for campo, valor in grupo.items()}
        data_br = data_operacao.strftime("%d/%m/%Y")
        if valores["ajuste_posicao"] != 0:
            raise ErroNota(
                f"A nota BM&F {nome_arquivo} de {data_br} tem ajuste de posição: "
                "só operações de day trade em futuros são suportadas."
            )
        ajuste = valores["ajuste_day_trade"]
        if abs(sum((operacao["ajuste"] for operacao in operacoes), Decimal("0")) - ajuste) > TOLERANCIA:
            raise ErroNota(f"Os ajustes das operações não conferem com o ajuste de day trade da nota {nome_arquivo} de {data_br}.")
        if abs(valores["valor_negocios"] - ajuste) > TOLERANCIA:
            raise ErroNota(f"O valor dos negócios não confere com o ajuste de day trade da nota {nome_arquivo} de {data_br}.")
        # Custos, impostos e IRRF são sempre débitos, mas nem sempre trazem o D na nota.
        def debito(*campos):
            return sum((abs(valores[campo]) for campo in campos), Decimal("0"))

        custos = debito("custos_operacionais")
        if abs(debito("taxa_operacional", "taxa_registro", "taxas_bmf", "outros_custos") - custos) > TOLERANCIA:
            raise ErroNota(f"As taxas não conferem com o total de custos operacionais da nota {nome_arquivo} de {data_br}.")
        custos += debito("outros")
        impostos = debito("impostos")
        irrf = debito("irrf", "irrf_day_trade", "irrf_operacional")
        resultado = ajuste - custos - impostos
        # O líquido da nota já desconta o IRRF, que é antecipação do imposto e não custo.
        if abs(resultado - irrf - valores["liquido_nota"]) > TOLERANCIA:
            raise ErroNota(f"O líquido da nota BM&F {nome_arquivo} de {data_br} não confere com ajustes e custos.")
        notas.append({
            "data": data_operacao,
            "operacoes": operacoes,
            "bruto": ajuste,
            "custos": custos,
            "impostos": impostos,
            "irrf": irrf,
            "liquido": resultado,
        })
        operacoes = []
        resumo = {}

    for indice, linha in enumerate(linhas):
        if DATE_PATTERN.fullmatch(linha):
            try:
                data_operacao = datetime.strptime(linha, "%d/%m/%Y").date()
            except ValueError as error:
                raise ErroNota(f"Data inválida na nota {nome_arquivo}: {linha}.") from error
            continue

        if BMF_TRADE_START.match(linha):
            match = BMF_TRADE_PATTERN.fullmatch(linha)
            if not match:
                raise ErroNota(f"Não consegui interpretar uma operação BM&F na nota {nome_arquivo}: {linha}.")
            lado, mercadoria, serie, _vencimento, quantidade, preco, tipo, valor, debito_credito, _taxa = match.groups()
            if tipo != "DAY TRADE":
                raise ErroNota(
                    f"A nota {nome_arquivo} tem operação BM&F do tipo {tipo}: "
                    "só day trade em futuros é suportado."
                )
            ajuste = _decimal_brasileiro(valor)
            operacoes.append({
                "lado": lado,
                "contrato": f"{mercadoria} {serie}",
                "quantidade": int(quantidade),
                "preco": _decimal_brasileiro(preco),
                "ajuste": ajuste if debito_credito == "C" else -ajuste,
            })
            continue

        normalizada = _normalizar_texto(linha)
        cabecalho = next((chave for chave in BMF_RESUMO if chave in normalizada), None)
        if cabecalho and operacoes:
            if indice + 1 >= len(linhas):
                raise ErroNota(f"O resumo BM&F da nota {nome_arquivo} está incompleto; confira a nota.")
            resumo[cabecalho] = _valores_resumo_bmf(nome_arquivo, linhas[indice + 1], BMF_RESUMO[cabecalho])
            if len(resumo) == len(BMF_RESUMO):
                finalizar()

    if operacoes:
        raise ErroNota(f"Não encontrei o resumo das operações BM&F na nota {nome_arquivo}.")
    return notas


def processar_textos_notas(textos):
    operacoes = []
    day_trades = []
    for nome_arquivo, texto in textos.items():
        operacoes.extend(_extrair_grupos(nome_arquivo, texto))
        day_trades.extend(_extrair_day_trades(nome_arquivo, texto))

    if not operacoes and not day_trades:
        raise ErroNota("As notas não contêm operações de compra ou venda reconhecidas.")

    # Na mesma data, compras antes de vendas: a ordem entre notas diferentes do
    # mesmo dia não é conhecida, e vender antes de comprar acusaria falta de posição.
    operacoes.sort(key=lambda operacao: (operacao["data"], operacao["lado"] != "C"))
    # A carteira e o preço médio são calculados no navegador (web/eventos.js), a
    # partir destas operações; aqui só extraímos e rateamos os custos das notas.
    custos_compra = sum(
        (operacao["custos"] for operacao in operacoes if operacao["lado"] == "C"), Decimal("0")
    )

    day_trades.sort(key=lambda nota: nota["data"])
    datas = [operacao["data"] for operacao in operacoes] + [nota["data"] for nota in day_trades]
    return {
        "dayTrades": [{
            "date": nota["data"].isoformat(),
            "market": "BMF",
            "trades": [{
                "side": operacao["lado"],
                "contract": operacao["contrato"],
                "quantity": operacao["quantidade"],
                "price": float(operacao["preco"]),
                "adjustment": float(operacao["ajuste"]),
            } for operacao in nota["operacoes"]],
            "gross": float(nota["bruto"]),
            "fees": float(nota["custos"]),
            "taxes": float(nota["impostos"]),
            "irrf": float(nota["irrf"]),
            "net": float(nota["liquido"]),
        } for nota in day_trades],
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
