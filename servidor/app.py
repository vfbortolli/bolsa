import hmac
import os
import re
import math
import threading
import time
from datetime import date, datetime
from pathlib import Path

import requests
from flask import Flask, abort, jsonify, redirect, request, send_from_directory
from werkzeug.exceptions import RequestEntityTooLarge

from carteira_notas import ErroNota, processar_notas_pdf


BRAPI_BASE_URL = "https://brapi.dev/api/v2"
BRAPI_API_KEY = os.getenv("BRAPI_API_KEY", "")
APP_USER = os.getenv("APP_USER", "admin")
APP_PASSWORD = os.getenv("APP_PASSWORD", "")
TICKER_PATTERN = re.compile(r"^[A-Z0-9]{4,12}$")
WEB_DIR = Path(__file__).resolve().parent.parent / "web"
WEB_EXTENSIONS = {".html", ".css", ".js"}
CATALOGO_TTL_SEGUNDOS = 6 * 60 * 60
_catalogo_cache = {"assets": None, "expira": 0.0}
_catalogo_lock = threading.Lock()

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
        # Falhas da brapi não podem reaproveitar o status dela: um 401 seria
        # confundido com a senha desta aplicação.
        status = 404 if response.status_code == 404 else 503 if response.status_code == 429 else 502
        raise ApiError(messages.get(response.status_code, "A brapi não conseguiu atender à consulta."), status)

    try:
        return response.json()
    except requests.exceptions.JSONDecodeError as error:
        raise ApiError("A brapi retornou uma resposta inválida.") from error


@app.get("/")
def index():
    return redirect("/bolsa/")


@app.get("/bolsa/")
def bolsa():
    return send_from_directory(WEB_DIR, "index.html")


@app.get("/bolsa/<filename>")
def bolsa_arquivo(filename):
    if "/" in filename or "\\" in filename or Path(filename).suffix not in WEB_EXTENSIONS:
        abort(404)
    return send_from_directory(WEB_DIR, filename)


# Endereços antigos continuam funcionando.
@app.get("/calculadora/")
def calculadora():
    return redirect("/bolsa/calculadora.html", 301)


@app.get("/carteira/")
def carteira():
    return redirect("/bolsa/carteira.html", 301)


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
    # O catálogo tem dezenas de páginas e muda pouco: guarda por algumas horas.
    with _catalogo_lock:
        if _catalogo_cache["assets"] is None or time.monotonic() >= _catalogo_cache["expira"]:
            try:
                _catalogo_cache["assets"] = baixar_catalogo()
            except ApiError as error:
                return jsonify({"error": str(error)}), error.status_code
            _catalogo_cache["expira"] = time.monotonic() + CATALOGO_TTL_SEGUNDOS
        return jsonify({"assets": _catalogo_cache["assets"]})


def baixar_catalogo():
    catalogo = {}
    conflitos = set()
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
    return [
        {"symbol": symbol, "type": tipo}
        for symbol, tipo in sorted(catalogo.items())
        if tipo is not None and symbol not in conflitos
    ]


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
    invalid_quotes = 0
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

        if requested_symbol not in symbols or requested_symbol in seen_symbols:
            return jsonify({"error": "A brapi retornou uma cotação inválida."}), 502
        seen_symbols.add(requested_symbol)
        # Um ativo sem cotação válida (ex.: deslistado) não deve derrubar os demais.
        if (
            not isinstance(symbol, str)
            or not TICKER_PATTERN.fullmatch(symbol)
            or not isinstance(price, (int, float))
            or isinstance(price, bool)
            or not math.isfinite(price)
            or price <= 0
            or parsed_timestamp is None
            or parsed_timestamp.tzinfo is None
        ):
            invalid_quotes += 1
            continue
        quotes.append({
            "requestedSymbol": requested_symbol,
            "symbol": symbol,
            "price": price,
            "time": timestamp,
        })

    if not quotes and invalid_quotes:
        return jsonify({"error": "A brapi retornou uma cotação inválida."}), 502
    if not quotes:
        return jsonify({"error": "A brapi não retornou cotações para os ativos informados."}), 404
    return jsonify({"quotes": quotes})


@app.errorhandler(RequestEntityTooLarge)
def request_too_large(_error):
    return jsonify({"error": "As notas selecionadas ultrapassam o limite de 16 MB."}), 413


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


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "5000")))