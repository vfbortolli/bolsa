from base64 import b64encode
from io import BytesIO
import unittest
from unittest.mock import patch

from app import ApiError, ErroNota, app, brapi_get


def basic(usuario, senha):
    return "Basic " + b64encode(f"{usuario}:{senha}".encode()).decode()


class AuthTest(unittest.TestCase):
    def setUp(self):
        patcher = patch("app.APP_PASSWORD", "teste")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = app.test_client()

    def test_sem_credencial(self):
        response = self.client.get("/bolsa/")
        self.assertEqual(response.status_code, 401)
        self.assertIn("Basic", response.headers["WWW-Authenticate"])

    def test_senha_errada(self):
        response = self.client.get("/bolsa/", headers={"Authorization": basic("admin", "errada")})
        self.assertEqual(response.status_code, 401)

    def test_usuario_errado(self):
        response = self.client.get("/bolsa/", headers={"Authorization": basic("outro", "teste")})
        self.assertEqual(response.status_code, 401)

    def test_credencial_correta(self):
        response = self.client.get("/bolsa/", headers={"Authorization": basic("admin", "teste")})
        self.assertEqual(response.status_code, 200)

    def test_healthz_sem_credencial(self):
        response = self.client.get("/healthz")
        self.assertEqual(response.status_code, 200)

    @patch("app.APP_PASSWORD", "")
    def test_sem_senha_configurada(self):
        response = self.client.get("/bolsa/", headers={"Authorization": basic("admin", "")})
        self.assertEqual(response.status_code, 503)


class OptionsTest(unittest.TestCase):
    def setUp(self):
        patcher = patch("app.APP_PASSWORD", "teste")
        patcher.start()
        self.addCleanup(patcher.stop)
        cache = patch.dict("app._catalogo_cache", {"assets": None, "expira": 0.0})
        cache.start()
        self.addCleanup(cache.stop)
        self.client = app.test_client()
        self.client.environ_base["HTTP_AUTHORIZATION"] = basic("admin", "teste")

    @patch("app.brapi_get")
    def test_expirations(self, get):
        get.return_value = {"underlying": "BBAS3", "expirations": ["2026-12-18"]}
        response = self.client.get("/api/options/expirations?underlying=bbas3")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["expirations"], ["2026-12-18"])
        get.assert_called_once_with("options/expirations", {"underlying": "BBAS3"})

    @patch("app.brapi_get")
    def test_chain_only_returns_contract_details(self, get):
        get.return_value = {
            "underlying": "BBAS3",
            "expirationDate": "2026-12-18",
            "series": [{"symbol": "BBASL123", "strike": 25.0, "side": "call", "close": 1.5}],
        }
        response = self.client.get("/api/options/chain?underlying=BBAS3&expirationDate=2026-12-18")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["series"], [{"symbol": "BBASL123", "strike": 25.0}])
        get.assert_called_once_with("options/chain", {
            "underlying": "BBAS3", "expirationDate": "2026-12-18", "side": "call"
        })

    @patch("app.brapi_get")
    def test_invalid_inputs_and_upstream_errors(self, get):
        self.assertEqual(self.client.get("/api/options/expirations?underlying=../a").status_code, 400)
        self.assertEqual(self.client.get("/api/options/chain?underlying=BBAS3&expirationDate=2026-02-30").status_code, 400)
        get.assert_not_called()
        get.side_effect = ApiError("Limite atingido.", 503)
        response = self.client.get("/api/options/expirations?underlying=BBAS3")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json["error"], "Limite atingido.")

    @patch("app.brapi_get")
    def test_malformed_or_wrong_response_is_not_used(self, get):
        get.return_value = {"underlying": "PETR4", "expirations": ["2026-12-18"]}
        self.assertEqual(self.client.get("/api/options/expirations?underlying=BBAS3").status_code, 502)
        get.return_value = {
            "underlying": "BBAS3", "expirationDate": "2026-12-18",
            "series": [{"symbol": "BBASX1", "strike": 1, "side": "put"}],
        }
        self.assertEqual(self.client.get("/api/options/chain?underlying=BBAS3&expirationDate=2026-12-18").status_code, 502)

    def test_static_pages_are_served_from_single_prefix(self):
        raiz = self.client.get("/")
        self.assertEqual(raiz.status_code, 302)
        self.assertTrue(raiz.headers["Location"].endswith("/bolsa/"))
        for path in (
            "/bolsa/",
            "/bolsa/index.html",
            "/bolsa/carteira.html",
            "/bolsa/historico.html",
            "/bolsa/calculadora.html",
            "/bolsa/app.js",
            "/bolsa/apuracao.js",
            "/bolsa/calculos.js",
            "/bolsa/carteira-csv.js",
            "/bolsa/carteira-dashboard.js",
            "/bolsa/historico.js",
            "/bolsa/calculadora.css",
            "/bolsa/carteira-dashboard.css",
        ):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, path)
            response.close()
        for path in ("/bolsa/carteira.csv", "/bolsa/..%2Fservidor%2Fapp.py", "/bolsa/inexistente.js", "/fiis/", "/api/fii?name=X"):
            self.assertEqual(self.client.get(path).status_code, 404, path)

    def test_old_addresses_redirect_to_new_prefix(self):
        self.assertTrue(self.client.get("/carteira/").headers["Location"].endswith("/bolsa/carteira.html"))
        self.assertTrue(self.client.get("/calculadora/").headers["Location"].endswith("/bolsa/calculadora.html"))

    @patch("app.processar_notas_pdf")
    def test_note_import_route_returns_calculated_positions(self, processar):
        processar.return_value = {
            "positions": [{"ativo": "BBAS3", "precoMedio": 17.2, "quantidade": 100}],
            "notesCount": 1,
            "tradesCount": 1,
            "purchaseFees": 2.0,
            "periodStart": "2025-01-01",
            "periodEnd": "2025-01-01",
        }
        response = self.client.post(
            "/api/carteira/notas",
            data={"notas": (BytesIO(b"%PDF-1.4"), "nota.pdf")},
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["positions"][0]["ativo"], "BBAS3")

    @patch("app.processar_notas_pdf")
    def test_note_import_route_surfaces_parser_errors(self, processar):
        processar.side_effect = ErroNota("Ticker não reconhecido.")
        response = self.client.post(
            "/api/carteira/notas",
            data={"notas": (BytesIO(b"%PDF-1.4"), "nota.pdf")},
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json["error"], "Ticker não reconhecido.")

    @patch("app.brapi_get")
    def test_asset_catalog_uses_public_pages_and_preserves_etf_ambiguity(self, get):
        get.side_effect = [
            {"results": [
                {"symbol": "BBAS3", "assetType": "stock", "subType": "stock"},
                {"symbol": "TAEE11", "assetType": "stock", "subType": "unit"},
                {"symbol": "BOVA11", "assetType": "fund", "subType": "etf"},
            ], "pagination": {"page": 1, "totalPages": 2, "hasNextPage": True}},
            {"results": [
                {"symbol": "XPLG11", "assetType": "fund", "subType": "fii"},
                {"symbol": "ABCD34", "assetType": "bdr", "subType": "bdr"},
            ], "pagination": {"page": 2, "totalPages": 2, "hasNextPage": False}},
        ]
        response = self.client.get("/api/carteira/tipos")
        self.assertEqual(response.status_code, 200)
        tipos = {item["symbol"]: item["type"] for item in response.json["assets"]}
        self.assertEqual(tipos, {
            "BBAS3": "acao", "TAEE11": "acao", "BOVA11": "etf",
            "XPLG11": "fii", "ABCD34": "outro",
        })
        self.assertEqual(get.call_count, 2)
        get.assert_any_call("tickers", {
            "limit": 2000, "page": 1, "sortBy": "symbol", "sortOrder": "asc",
        }, auth=False)

    @patch("app.brapi_get")
    def test_asset_catalog_does_not_guess_conflicting_or_missing_types(self, get):
        get.return_value = {"results": [
            {"symbol": "TEST3", "assetType": "stock", "subType": "stock"},
            {"symbol": "TEST3", "assetType": "fund", "subType": "fii"},
            {"symbol": "ABCD3", "assetType": "stock"},
        ], "pagination": {"page": 1, "totalPages": 1, "hasNextPage": False}}
        self.assertEqual(self.client.get("/api/carteira/tipos").json["assets"], [])

    @patch("app.brapi_get")
    def test_asset_catalog_surfaces_upstream_errors_and_bad_pagination(self, get):
        get.side_effect = ApiError("Limite atingido.", 503)
        response = self.client.get("/api/carteira/tipos")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json["error"], "Limite atingido.")
        get.side_effect = None
        get.return_value = {"results": [], "pagination": {"page": 1, "totalPages": 2, "hasNextPage": False}}
        self.assertEqual(self.client.get("/api/carteira/tipos").status_code, 502)

    @patch("app.brapi_get")
    def test_asset_catalog_is_cached_between_requests(self, get):
        get.return_value = {"results": [
            {"symbol": "BBAS3", "assetType": "stock", "subType": "stock"},
        ], "pagination": {"page": 1, "totalPages": 1, "hasNextPage": False}}
        primeira = self.client.get("/api/carteira/tipos").json
        segunda = self.client.get("/api/carteira/tipos").json
        self.assertEqual(primeira, segunda)
        self.assertEqual(get.call_count, 1)

    @patch("app.requests.get")
    def test_upstream_status_is_not_forwarded(self, get):
        for status_brapi, esperado in ((401, 502), (403, 502), (500, 502), (429, 503), (404, 404)):
            get.return_value.ok = False
            get.return_value.status_code = status_brapi
            with self.assertRaises(ApiError) as contexto:
                brapi_get("stocks/quote")
            self.assertEqual(contexto.exception.status_code, esperado, status_brapi)

    @patch("app.BRAPI_API_KEY", "test-token")
    @patch("app.requests.get")
    def test_public_catalog_request_does_not_send_api_key(self, get):
        get.return_value.ok = True
        get.return_value.json.return_value = {}
        brapi_get("tickers", {"limit": 2000, "page": 1}, auth=False)
        self.assertEqual(get.call_args.kwargs["headers"], {})
        self.assertEqual(get.call_args.kwargs["params"], {"limit": 2000, "page": 1})

    @patch("app.brapi_get")
    def test_quote_route_returns_price_and_market_timestamp(self, get):
        get.return_value = {
            "results": [{
                "requestedSymbol": "BBAS3",
                "symbol": "BBAS3",
                "data": {
                    "regularMarketPrice": 28.45,
                    "regularMarketTime": "2026-12-07T20:00:00.000Z",
                },
            }],
        }

        response = self.client.post("/api/carteira/cotacoes", json={"symbols": ["bbas3"]})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["quotes"], [{
            "requestedSymbol": "BBAS3",
            "symbol": "BBAS3",
            "price": 28.45,
            "time": "2026-12-07T20:00:00.000Z",
        }])
        get.assert_called_once_with("stocks/quote", {"symbols": "BBAS3"})

    @patch("app.brapi_get")
    def test_quote_route_accepts_partial_results(self, get):
        get.return_value = {
            "results": [{
                "requestedSymbol": "BBAS3",
                "symbol": "BBAS3",
                "data": {
                    "regularMarketPrice": 28.45,
                    "regularMarketTime": "2026-12-07T20:00:00.000Z",
                },
            }],
        }

        response = self.client.post(
            "/api/carteira/cotacoes",
            json={"symbols": ["BBAS3", "ITUB4"]},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json["quotes"]), 1)

    @patch("app.brapi_get")
    def test_quote_route_skips_invalid_quote_and_keeps_the_others(self, get):
        get.return_value = {
            "results": [
                {"requestedSymbol": "DEVA11", "symbol": "DEVA11", "data": {"regularMarketPrice": None}},
                {
                    "requestedSymbol": "BBAS3",
                    "symbol": "BBAS3",
                    "data": {
                        "regularMarketPrice": 28.45,
                        "regularMarketTime": "2026-12-07T20:00:00.000Z",
                    },
                },
            ],
        }

        response = self.client.post("/api/carteira/cotacoes", json={"symbols": ["DEVA11", "BBAS3"]})

        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["requestedSymbol"] for item in response.json["quotes"]], ["BBAS3"])

    @patch("app.brapi_get")
    def test_quote_route_rejects_invalid_symbols_and_malformed_quotes(self, get):
        for body in (
            {"symbols": []},
            {"symbols": ["../a"]},
            {"symbols": ["BBAS3"] * 51},
        ):
            response = self.client.post("/api/carteira/cotacoes", json=body)
            self.assertEqual(response.status_code, 400)
        get.assert_not_called()

        get.return_value = {
            "results": [{
                "requestedSymbol": "BBAS3",
                "symbol": "BBAS3",
                "data": {"regularMarketPrice": float("nan"), "regularMarketTime": "invalid"},
            }],
        }
        response = self.client.post("/api/carteira/cotacoes", json={"symbols": ["BBAS3"]})
        self.assertEqual(response.status_code, 502)


if __name__ == "__main__":
    unittest.main()
