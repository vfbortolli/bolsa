import unittest
from unittest.mock import patch

from carteira_notas import ErroNota, processar_notas_pdf, processar_textos_notas


class CarteiraNotasTest(unittest.TestCase):
    def test_calculates_weighted_cost_with_buy_fees_and_reduces_units_on_sale(self):
        resultado = processar_textos_notas({
            "operacoes.txt": "\n".join([
                "1-BOVESPA C VISTA BRASIL ON NM @ 100 10,00 1.000,00 D",
                "1-BOVESPA C VISTA FII XP LOG XPLG11 CI @ 10 20,00 200,00 D",
                "01/01/2025",
                "1.202,36Líquido para 02/01/2025 D",
                "1-BOVESPA V VISTA BRASIL ON NM @ 40 12,00 480,00 C",
                "02/01/2025",
                "478,88Líquido para 03/01/2025 C",
                "1-BOVESPA C VISTA BRASIL ON NM @ 40 13,00 520,00 D",
                "03/01/2025",
                "521,26Líquido para 05/01/2025 D",
            ])
        })

        self.assertEqual(resultado["tradesCount"], 4)
        self.assertAlmostEqual(resultado["purchaseFees"], 3.62)
        positions = {item["ativo"]: item for item in resultado["positions"]}
        self.assertEqual(positions["BBAS3"]["quantidade"], 100)
        self.assertAlmostEqual(positions["BBAS3"]["precoMedio"], 11.2244)
        self.assertAlmostEqual(positions["XPLG11"]["precoMedio"], 20.039333333333334)
        self.assertEqual(resultado["trades"], [
            {"date": "2025-01-01", "ticker": "BBAS3", "market": "VISTA", "side": "C", "quantity": 100,
             "price": 10.0, "value": 1000.0, "fees": 2.36 * 1000 / 1200, "irrf": 0.0},
            {"date": "2025-01-01", "ticker": "XPLG11", "market": "VISTA", "side": "C", "quantity": 10,
             "price": 20.0, "value": 200.0, "fees": 2.36 * 200 / 1200, "irrf": 0.0},
            {"date": "2025-01-02", "ticker": "BBAS3", "market": "VISTA", "side": "V", "quantity": 40,
             "price": 12.0, "value": 480.0, "fees": 1.12, "irrf": 0.0},
            {"date": "2025-01-03", "ticker": "BBAS3", "market": "VISTA", "side": "C", "quantity": 40,
             "price": 13.0, "value": 520.0, "fees": 1.26, "irrf": 0.0},
        ])

    def test_supports_xp_fee_summary_layout(self):
        resultado = processar_textos_notas({
            "xp.txt": "\n".join([
                "1-BOVESPA C VISTA TREND OURO GOLD11 CI @ 50 27,49 1.374,50 D",
                "30/01/2026",
                "1.396,93Líquido para 03/02/2026 D",
            ])
        })

        self.assertAlmostEqual(resultado["positions"][0]["precoMedio"], 27.9386)

    def test_history_is_chronological_and_keeps_closed_positions(self):
        resultado = processar_textos_notas({
            "venda.txt": "\n".join([
                "1-BOVESPA V VISTA BRASIL ON NM @ 10 12,00 120,00 C",
                "02/01/2025",
                "120,00Líquido para 03/01/2025 C",
            ]),
            "compra.txt": "\n".join([
                "1-BOVESPA C VISTA BRASIL ON NM @ 10 10,00 100,00 D",
                "01/01/2025",
                "100,00Líquido para 02/01/2025 D",
            ]),
        })
        self.assertEqual(resultado["positions"], [])
        self.assertEqual(
            [(item["date"], item["side"], item["price"]) for item in resultado["trades"]],
            [("2025-01-01", "C", 10.0), ("2025-01-02", "V", 12.0)],
        )

    def test_rejects_unmapped_symbols_and_sales_without_complete_history(self):
        unknown = "\n".join([
            "1-BOVESPA C VISTA NOME DESCONHECIDO ON @ 1 10,00 10,00 D",
            "01/01/2025",
            "10,01Líquido para 02/01/2025 D",
        ])
        with self.assertRaisesRegex(ErroNota, "Não reconheci o ticker"):
            processar_textos_notas({"unknown.txt": unknown})

        sale = "\n".join([
            "1-BOVESPA V VISTA BRASIL ON NM @ 1 10,00 10,00 C",
            "01/01/2025",
            "9,99Líquido para 02/01/2025 C",
        ])
        with self.assertRaisesRegex(ErroNota, "maior que a quantidade comprada"):
            processar_textos_notas({"sale.txt": sale})


    def test_resolves_ticker_by_exact_name_and_share_class(self):
        def nota(especificacao):
            return {"n.txt": "\n".join([
                f"1-BOVESPA C VISTA {especificacao} @ 100 10,00 1.000,00 D",
                "01/01/2025",
                "1.000,00Líquido para 02/01/2025 D",
            ])}

        casos = {
            "PETROBRAS          ON N2": "PETR3",
            "PETROBRAS          PN N2": "PETR4",
            "BRADESCO          PN N1": "BBDC4",
            "ITAUUNIBANCO          ON N1": "ITUB3",
            "ITAUUNIBANCO          PN N1": "ITUB4",
            "TAESA          UNT N2": "TAEE11",
            "COPEL          PNB N2": "CPLE6",
            "ISHARES BOVA          CI ATZ": "BOVA11",
        }
        for especificacao, ticker in casos.items():
            self.assertEqual(processar_textos_notas(nota(especificacao))["trades"][0]["ticker"], ticker)
        # Ticker explícito na especificação dispensa o mapeamento, inclusive com um dígito.
        self.assertEqual(processar_textos_notas(nota("WEG WEGE3 ON NM"))["trades"][0]["ticker"], "WEGE3")
        self.assertEqual(processar_textos_notas(nota("FII HGCR HGCR11 CI"))["trades"][0]["ticker"], "HGCR11")
        for desconhecido in ("BRASILAGRO          ON NM", "VALE          PN", "PETROBRAS"):
            with self.assertRaisesRegex(ErroNota, "Não reconheci o ticker"):
                processar_textos_notas(nota(desconhecido))

    def test_separates_withheld_tax_from_sale_costs(self):
        resultado = processar_textos_notas({"n.txt": "\n".join([
            "1-BOVESPA C VISTA BRASIL ON NM @ 100 10,00 1.000,00 D",
            "01/01/2025",
            "1.000,00Líquido para 02/01/2025 D",
            "1-BOVESPA V VISTA BRASIL ON NM @ 100 12,00 1.200,00 C",
            "0,06I.R.R.F. s/ operações, base R$1.200,00",
            "02/01/2025",
            "1.199,00Líquido para 03/01/2025 C",
        ])})
        venda = resultado["trades"][1]
        self.assertAlmostEqual(venda["irrf"], 0.06)
        self.assertAlmostEqual(venda["fees"], 0.94)
        self.assertEqual(resultado["trades"][0]["irrf"], 0)

    def test_withheld_tax_on_buy_only_note_is_ignored(self):
        resultado = processar_textos_notas({"n.txt": "\n".join([
            "1-BOVESPA C VISTA BRASIL ON NM @ 100 10,00 1.000,00 D",
            "244,39I.R.R.F. s/ operações, base R$1.221,96",
            "01/01/2025",
            "1.002,00Líquido para 02/01/2025 D",
        ])})
        self.assertAlmostEqual(resultado["trades"][0]["fees"], 2.0)
        self.assertEqual(resultado["trades"][0]["irrf"], 0)

    def test_rejects_settlement_that_implies_negative_costs(self):
        with self.assertRaisesRegex(ErroNota, "incompatível"):
            processar_textos_notas({"n.txt": "\n".join([
                "1-BOVESPA C VISTA BRASIL ON NM @ 100 10,00 1.000,00 D",
                "01/01/2025",
                "990,00Líquido para 02/01/2025 D",
            ])})

    def test_same_day_buy_in_another_note_is_processed_before_sale(self):
        resultado = processar_textos_notas({
            "a-venda.txt": "\n".join([
                "1-BOVESPA V VISTA BRASIL ON NM @ 10 12,00 120,00 C",
                "01/01/2025",
                "120,00Líquido para 02/01/2025 C",
            ]),
            "b-compra.txt": "\n".join([
                "1-BOVESPA C VISTA BRASIL ON NM @ 10 10,00 100,00 D",
                "01/01/2025",
                "100,00Líquido para 02/01/2025 D",
            ]),
        })
        self.assertEqual([item["side"] for item in resultado["trades"]], ["C", "V"])

    def test_distinct_files_with_same_name_are_all_processed(self):
        textos = {
            b"%PDF-compra": "\n".join([
                "1-BOVESPA C VISTA BRASIL ON NM @ 10 10,00 100,00 D",
                "01/01/2025",
                "100,00Líquido para 02/01/2025 D",
            ]),
            b"%PDF-venda": "\n".join([
                "1-BOVESPA V VISTA BRASIL ON NM @ 4 12,00 48,00 C",
                "02/01/2025",
                "48,00Líquido para 03/01/2025 C",
            ]),
        }

        class LeitorFalso:
            is_encrypted = False

            def __init__(self, fluxo):
                texto = textos[fluxo.getvalue()]
                self.pages = [type("Pagina", (), {"extract_text": lambda _self: texto})()]

        with patch("carteira_notas.PdfReader", LeitorFalso):
            resultado = processar_notas_pdf([("nota.pdf", conteudo) for conteudo in textos])
        self.assertEqual(resultado["notesCount"], 2)
        self.assertEqual(resultado["positions"][0]["quantidade"], 6)


if __name__ == "__main__":
    unittest.main()
