import hmac
import os
import re
import math
from datetime import date, datetime
from pathlib import Path

import requests
from flask import Flask, abort, jsonify, redirect, render_template, request, send_from_directory
from werkzeug.exceptions import RequestEntityTooLarge

from carteira_notas import ErroNota, processar_notas_pdf


BRAPI_BASE_URL = "https://brapi.dev/api/v2"
BRAPI_API_KEY = os.getenv("BRAPI_API_KEY", "")
APP_USER = os.getenv("APP_USER", "admin")
APP_PASSWORD = os.getenv("APP_PASSWORD", "")
TICKER_PATTERN = re.compile(r"^[A-Z0-9]{4,12}$")
CALCULADORA_DIR = Path(__file__).resolve().parent.parent

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 * 1024


@app.get("/healthz")
def healthz():
    return "ok"


@app.before_request
def exigir_autenticacao():
    if request.path == "/healthz":
        return None
    if not APP_PASSWORD:
        return jsonify({"error": "Configure APP_PASSWORD para usar a aplicação."}), 503

    auth = request.authorization
    usuario = (auth.username or "") if auth and auth.type == "basic" else ""
    senha = (auth.password or "") if auth and auth.type == "basic" else ""
    usuario_ok = hmac.compare_digest(usuario.encode(), APP_USER.encode())
    senha_ok = hmac.compare_digest(senha.encode(), APP_PASSWORD.encode())
    if not (usuario_ok and senha_ok):
        return (
            jsonify({"error": "Autenticação necessária."}),
            401,
            {"WWW-Authenticate": 'Basic realm="bolsa", charset="UTF-8"'},
        )
    return None


class ApiError(Exception):
    def __init__(self, message, status_code=502):
        super().__init__(message)
        self.status_code = status_code


def brapi_get(path, params=None, *, auth=True):
    headers = {"Authorization": f"Bearer {BRAPI_API_KEY}"} if auth and BRAPI_API_KEY else {}
    try:
        response = requests.get(
            f"{BRAPI_BASE_URL}/{path}",
            params=params or {},
            headers=headers,
            timeout=12,
        )
    except requests.RequestException as error:
        raise ApiError("Não foi possível conectar à brapi. Tente novamente.") from error

    if not response.ok:
        messages = {
            401: "A brapi recusou a chave. Confira BRAPI_API_KEY.",
            403: "Este recurso exige um plano da brapi que inclua a consulta.",
            404: "A brapi não encontrou dados para esta consulta.",
            429: "Limite de consultas da brapi atingido. Aguarde e tente novamente.",
        }
        raise ApiError(messages.get(response.status_code, "A brapi não conseguiu atender à consulta."), response.status_code)

    try:
        return response.json()
    except requests.exceptions.JSONDecodeError as error:
        raise ApiError("A brapi retornou uma resposta inválida.") from error


def search_fiis(query):
    payload = brapi_get(
        "tickers",
        {"search": query, "subType": "fii", "limit": 8, "sortBy": "symbol"},
    )
    results = payload.get("results", [])
    return [
        {"symbol": item.get("symbol"), "name": item.get("name") or item.get("longName")}
        for item in results
        if item.get("symbol") and item.get("subType") == "fii"
    ]


def resolve_symbol(value):
    value = value.strip()
    if TICKER_PATTERN.fullmatch(value.upper()):
        return value.upper()

    matches = search_fiis(value)
    exact_match = next(
        (item for item in matches if (item.get("name") or "").casefold() == value.casefold()),
        None,
    )
    if exact_match:
        return exact_match["symbol"]
    raise ApiError("Não encontrei um FII com esse nome exato. Escolha uma sugestão da lista.", 404)


@app.get("/")
def index():
    return redirect("/bolsa/")


@app.get("/fiis/")
def fiis():
    return render_template("index.html")


@app.get("/calculadora/")
def calculadora():
    return send_from_directory(CALCULADORA_DIR, "calculadora.html")


@app.get("/carteira/")
def carteira():
    return send_from_directory(CALCULADORA_DIR, "carteira.html")


@app.get("/bolsa/")
def bolsa():
    return send_from_directory(CALCULADORA_DIR, "index.html")


@app.post("/api/carteira/notas")
def importar_notas():
    arquivos = request.files.getlist("notas")
    try:
        resultado = processar_notas_pdf([
            (arquivo.filename or "nota.pdf", arquivo.read())
            for arquivo in arquivos
        ])
    except ErroNota as error:
        return jsonify({"error": str(error)}), 400
    return jsonify(resultado)


@app.get("/api/carteira/tipos")
def tipos_ativos():
    catalogo = {}
    conflitos = set()
    try:
        page = 1
        total_pages = None
        while True:
            payload = brapi_get("tickers", {
                "limit": 2000, "page": page, "sortBy": "symbol", "sortOrder": "asc",
            }, auth=False)
            results = payload.get("results") if isinstance(payload, dict) else None
            pagination = payload.get("pagination") if isinstance(payload, dict) else None
            if (
                not isinstance(results, list)
                or not isinstance(pagination, dict)
                or pagination.get("page") != page
                or not isinstance(pagination.get("totalPages"), int)
                or not 1 <= pagination["totalPages"] <= 100
                or page > pagination["totalPages"]
                or (total_pages is not None and pagination["totalPages"] != total_pages)
                or not isinstance(pagination.get("hasNextPage"), bool)
                or pagination["hasNextPage"] != (page < pagination["totalPages"])
                or (pagination["hasNextPage"] and not results)
            ):
                raise ApiError("A brapi retornou um catálogo de ativos inválido.")
            total_pages = pagination["totalPages"]
            for item in results:
                if not isinstance(item, dict):
                    raise ApiError("A brapi retornou um ativo inválido no catálogo.")
                symbol = item.get("symbol")
                if not isinstance(symbol, str) or not TICKER_PATTERN.fullmatch(symbol):
                    continue
                subtype = item.get("subType")
                asset_type = item.get("assetType")
                tipo = (
                    "acao" if asset_type == "stock" and subtype in ("stock", "unit")
                    else "fii" if asset_type == "fund" and subtype == "fii"
                    else "etf" if asset_type == "fund" and subtype == "etf"
                    else "outro" if subtype in ("bdr", "fi-infra", "fi-agro", "fip", "fidc")
                    else None
                )
                if symbol in catalogo and catalogo[symbol] != tipo:
                    conflitos.add(symbol)
                catalogo[symbol] = tipo
            if not pagination["hasNextPage"]:
                break
            page += 1
        return jsonify({"assets": [
            {"symbol": symbol, "type": tipo}
            for symbol, tipo in sorted(catalogo.items())
            if tipo is not None and symbol not in conflitos
        ]})
    except ApiError as error:
        return jsonify({"error": str(error)}), error.status_code


@app.post("/api/carteira/cotacoes")
def consultar_cotacoes():
    if not request.is_json:
        return jsonify({"error": "Envie a lista de ativos em formato JSON."}), 400

    body = request.get_json(silent=True)
    symbols = body.get("symbols") if isinstance(body, dict) else None
    if (
        not isinstance(symbols, list)
        or not symbols
        or len(symbols) > 50
        or not all(isinstance(symbol, str) and TICKER_PATTERN.fullmatch(symbol.strip().upper()) for symbol in symbols)
    ):
        return jsonify({"error": "Informe de 1 a 50 tickers válidos para consultar."}), 400

    symbols = list(dict.fromkeys(symbol.strip().upper() for symbol in symbols))
    try:
        payload = brapi_get("stocks/quote", {"symbols": ",".join(symbols)})
    except ApiError as error:
        return jsonify({"error": str(error)}), error.status_code

    results = payload.get("results") if isinstance(payload, dict) else None
    if not isinstance(results, list):
        return jsonify({"error": "A brapi retornou cotações inválidas."}), 502

    quotes = []
    seen_symbols = set()
    for result in results:
        if not isinstance(result, dict):
            return jsonify({"error": "A brapi retornou cotações inválidas."}), 502

        requested_symbol = result.get("requestedSymbol")
        symbol = result.get("symbol")
        data = result.get("data")
        price = data.get("regularMarketPrice") if isinstance(data, dict) else None
        timestamp = data.get("regularMarketTime") if isinstance(data, dict) else None
        try:
            parsed_timestamp = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
        except (AttributeError, ValueError):
            parsed_timestamp = None

        if (
            requested_symbol not in symbols
            or requested_symbol in seen_symbols
            or not isinstance(symbol, str)
            or not TICKER_PATTERN.fullmatch(symbol)
            or not isinstance(price, (int, float))
            or isinstance(price, bool)
            or not math.isfinite(price)
            or price <= 0
            or parsed_timestamp is None
            or parsed_timestamp.tzinfo is None
        ):
            return jsonify({"error": "A brapi retornou uma cotação inválida."}), 502

        seen_symbols.add(requested_symbol)
        quotes.append({
            "requestedSymbol": requested_symbol,
            "symbol": symbol,
            "price": price,
            "time": timestamp,
        })

    if not quotes:
        return jsonify({"error": "A brapi não retornou cotações para os ativos informados."}), 404
    return jsonify({"quotes": quotes})


@app.errorhandler(RequestEntityTooLarge)
def request_too_large(_error):
    return jsonify({"error": "As notas selecionadas ultrapassam o limite de 16 MB."}), 413


@app.get("/calculadora/<filename>")
@app.get("/carteira/<filename>")
@app.get("/bolsa/<filename>")
def calculadora_arquivo(filename):
    if filename not in {
        "calculadora.html",
        "carteira.html",
        "calculadora.css",
        "calculos.js",
        "carteira-csv.js",
        "app.js",
        "carteira-dashboard.css",
        "carteira-dashboard.js",
        "index.html",
        "historico.html",
        "historico.js",
        "apuracao.js",
    }:
        abort(404)
    return send_from_directory(CALCULADORA_DIR, filename)


@app.get("/api/options/expirations")
def option_expirations():
    underlying = request.args.get("underlying", "").strip().upper()
    if not TICKER_PATTERN.fullmatch(underlying):
        return jsonify({"error": "Informe um ticker válido para o ativo."}), 400
    try:
        payload = brapi_get("options/expirations", {"underlying": underlying})
        expirations = payload.get("expirations") if isinstance(payload, dict) else None
        if (
            not isinstance(payload, dict)
            or payload.get("underlying") != underlying
            or not isinstance(expirations, list)
            or not all(isinstance(item, str) and valid_date(item) for item in expirations)
        ):
            raise ApiError("A brapi retornou vencimentos inválidos.")
        return jsonify({"underlying": underlying, "expirations": expirations})
    except ApiError as error:
        return jsonify({"error": str(error)}), error.status_code


def valid_date(value):
    try:
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


@app.get("/api/options/chain")
def option_chain():
    underlying = request.args.get("underlying", "").strip().upper()
    expiration = request.args.get("expirationDate", "").strip()
    if not TICKER_PATTERN.fullmatch(underlying) or not valid_date(expiration):
        return jsonify({"error": "Informe um ticker e um vencimento válidos."}), 400
    try:
        payload = brapi_get(
            "options/chain",
            {"underlying": underlying, "expirationDate": expiration, "side": "call"},
        )
        series = payload.get("series") if isinstance(payload, dict) else None
        if (
            not isinstance(payload, dict)
            or payload.get("underlying") != underlying
            or payload.get("expirationDate") != expiration
            or not isinstance(series, list)
            or not all(
                isinstance(item, dict)
                and isinstance(item.get("symbol"), str)
                and bool(item["symbol"])
                and item.get("side") == "call"
                and isinstance(item.get("strike"), (int, float))
                and not isinstance(item["strike"], bool)
                and 0 < item["strike"] < float("inf")
                for item in series
            )
        ):
            raise ApiError("A brapi retornou uma cadeia de opções inválida.")
        return jsonify({
            "underlying": underlying,
            "expirationDate": expiration,
            "series": [{"symbol": item["symbol"], "strike": item["strike"]} for item in series],
        })
    except ApiError as error:
        return jsonify({"error": str(error)}), error.status_code


@app.get("/api/search")
def search():
    query = request.args.get("q", "").strip()
    if len(query) < 2:
        return jsonify({"results": []})
    try:
        return jsonify({"results": search_fiis(query)})
    except ApiError as error:
        return jsonify({"error": str(error)}), error.status_code


@app.get("/api/fii")
def get_fii():
    raw_name = request.args.get("name", "").strip()
    if not raw_name:
        return jsonify({"error": "Informe o ticker ou nome do FII."}), 400

    try:
        symbol = resolve_symbol(raw_name)
        payload = brapi_get("fii/indicators", {"symbols": symbol})
    except ApiError as error:
        return jsonify({"error": str(error)}), error.status_code

    funds = payload.get("fiis", [])
    fund = next((item for item in funds if item.get("symbol", "").upper() == symbol), None)
    if not fund:
        return jsonify({"error": "A brapi não retornou indicadores atuais para esse FII."}), 404

    pvp = fund.get("priceToNav")
    segment = fund.get("segmentType")
    evaluation = {"rule": "Sem regra definida para este segmento.", "passes": None}
    if isinstance(pvp, (int, float)) and segment == "tijolo":
        evaluation = {
            "rule": "P/VP abaixo de 1,02",
            "passes": pvp < 1.02,
            "message": "Dentro do limite que você definiu para FIIs de tijolo."
            if pvp < 1.02
            else "Acima do limite de 1,02 que você definiu para FIIs de tijolo.",
        }
    elif isinstance(pvp, (int, float)) and segment == "papel":
        evaluation = {
            "rule": "P/VP igual ou abaixo de 1,00",
            "passes": pvp <= 1.00,
            "message": "Dentro do limite que você definiu para FIIs de papel."
            if pvp <= 1.00
            else "Acima de 1,00: fora do limite que você definiu para FIIs de papel.",
        }

    return jsonify(
        {
            "symbol": fund.get("symbol"),
            "name": fund.get("name"),
            "segment": segment,
            "sector": fund.get("segmentoAtuacao"),
            "asOfDate": fund.get("asOfDate"),
            "price": fund.get("price"),
            "navPerShare": fund.get("navPerShare"),
            "pvp": pvp,
            "dividendYield12m": fund.get("dividendYield12m"),
            "monthlyReturn": fund.get("monthlyReturn"),
            "evaluation": evaluation,
        }
    )


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "5000")))