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
        self.assertNotIn("positions", resultado)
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

        self.assertAlmostEqual(resultado["trades"][0]["fees"], 22.43)

    def test_history_is_chronological(self):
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
        self.assertEqual(
            [(item["date"], item["side"], item["price"]) for item in resultado["trades"]],
            [("2025-01-01", "C", 10.0), ("2025-01-02", "V", 12.0)],
        )

    def test_rejects_unmapped_symbols(self):
        unknown = "\n".join([
            "1-BOVESPA C VISTA NOME DESCONHECIDO ON @ 1 10,00 10,00 D",
            "01/01/2025",
            "10,01Líquido para 02/01/2025 D",
        ])
        with self.assertRaisesRegex(ErroNota, "Não reconheci o ticker"):
            processar_textos_notas({"unknown.txt": unknown})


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
        self.assertEqual([item["side"] for item in resultado["trades"]], ["C", "V"])


def nota_bmf(operacoes, data="17/12/2026", resumo=None):
    """Texto de uma página BM&F da XP, no formato extraído pelo pypdf."""
    return "\n".join([
        "Negociações",
        "C/V Mercadoria Vencimento Quantidade Preço/Ajuste Tipo Negócio Vlr de Operação/Ajuste D/C Taxa Operacional",
        *operacoes,
        "NOTA DE NEGOCIAÇÃO Nr. nota",
        "285.264",
        "Folha",
        "1",
        "Data pregão",
        data,
        "Venda disponível Compra disponível Venda Opções Compra Opções Valor dos negócios",
        *(resumo or [
            "0,00 0,00 0,00 0,00 67,00 | C ",
            "IRRF IRRF Day Trade (proj.) Taxa operacional Taxa registro BM&F Taxas BM&F (emol+f.gar)",
            "0,00|  0,59 6,00 0,96 0,54 | D ",
            " +Outros Custos Impostos Ajuste de posição Ajuste day trade Total de custos operacionais",
            " 0,00 0,60 0,00 |   67,00 | C 7,50 | D ",
            "Outros IRRF operacional Total Conta Investimento Total Conta Normal Total liquido (#) Total líquido da nota",
            "0,00 0,00 0,00|  58,91 | C 59,50 | C 58,31 | C ",
        ]),
    ])


OPERACOES_BMF = [
    "C WIN G27 17/02/2027 1 167.565,00 DAY TRADE 118,20 C 1,00",
    "C WIN G27 17/02/2027 1 167.820,00 DAY TRADE 67,20 C 1,00",
    "C WIN G27 17/02/2027 1 168.255,00 DAY TRADE 19,80 D 1,00",
    "V WIN G27 17/02/2027 1 168.010,00 DAY TRADE 29,20 D 1,00",
    "V WIN G27 17/02/2027 1 167.580,00 DAY TRADE 115,20 D 1,00",
    "V WIN G27 17/02/2027 1 168.385,00 DAY TRADE 45,80 C 1,00",
]


class DayTradeBmfTest(unittest.TestCase):
    def test_extracts_futures_day_trade_with_costs_and_irrf(self):
        resultado = processar_textos_notas({"bmf.txt": nota_bmf(OPERACOES_BMF)})

        self.assertEqual(resultado["trades"], [])
        self.assertEqual(len(resultado["dayTrades"]), 1)
        dia = resultado["dayTrades"][0]
        self.assertEqual(dia["date"], "2026-12-17")
        self.assertEqual(dia["market"], "BMF")
        self.assertAlmostEqual(dia["gross"], 67.0)
        self.assertAlmostEqual(dia["fees"], 7.5)
        self.assertAlmostEqual(dia["taxes"], 0.6)
        self.assertAlmostEqual(dia["irrf"], 0.59)
        self.assertAlmostEqual(dia["net"], 58.9)
        self.assertEqual(dia["trades"][0], {
            "side": "C", "contract": "WIN G27", "quantity": 1, "price": 167565.0, "adjustment": 118.2,
        })
        self.assertAlmostEqual(dia["trades"][2]["adjustment"], -19.8)
        self.assertEqual((resultado["periodStart"], resultado["periodEnd"]), ("2026-12-17", "2026-12-17"))

    def test_bovespa_and_bmf_pages_in_the_same_file(self):
        bovespa = "\n".join([
            "1-BOVESPA C VISTA FII XP MALLS XPML11 CI @ 6 90,14 540,84 D",
            "01/12/2026",
            "541,00Líquido para 03/12/2026 D",
        ])
        resultado = processar_textos_notas({"mista.txt": bovespa + "\n" + nota_bmf(OPERACOES_BMF)})
        self.assertEqual([item["ticker"] for item in resultado["trades"]], ["XPML11"])
        self.assertEqual([dia["date"] for dia in resultado["dayTrades"]], ["2026-12-17"])

    def test_loss_day_has_no_irrf(self):
        operacoes = [
            "C WIN Z26 16/12/2026 1 165.570,00 DAY TRADE 32,80 C 1,00",
            "V WIN Z26 16/12/2026 1 165.565,00 DAY TRADE 33,80 D 1,00",
        ]
        resumo = [
            "0,00 0,00 0,00 0,00 1,00 | D ",
            "IRRF IRRF Day Trade (proj.) Taxa operacional Taxa registro BM&F Taxas BM&F (emol+f.gar)",
            "0,00|  0,00 2,00 0,32 0,18 | D ",
            " +Outros Custos Impostos Ajuste de posição Ajuste day trade Total de custos operacionais",
            " 0,00 0,20 0,00 |   1,00 | D 2,50 | D ",
            "Outros IRRF operacional Total Conta Investimento Total Conta Normal Total liquido (#) Total líquido da nota",
            "0,00 0,00 0,00|  3,50 | D 3,50 | D 3,70 | D ",
        ]
        dia = processar_textos_notas({"p.txt": nota_bmf(operacoes, "10/12/2026", resumo)})["dayTrades"][0]
        self.assertAlmostEqual(dia["gross"], -1.0)
        self.assertAlmostEqual(dia["net"], -3.7)
        self.assertAlmostEqual(dia["irrf"], 0.0)

    def test_rejects_adjustments_that_do_not_match_the_summary(self):
        operacoes = OPERACOES_BMF[:-1] + ["V WIN G27 17/02/2027 1 168.385,00 DAY TRADE 45,80 D 1,00"]
        textos = {"x.txt": nota_bmf(operacoes)}
        with self.assertRaisesRegex(ErroNota, "ajustes das operações não conferem"):
            processar_textos_notas(textos)

    def test_rejects_net_value_that_does_not_match(self):
        texto = nota_bmf(OPERACOES_BMF).replace("59,50 | C 58,31 | C", "59,50 | C 50,00 | C")
        with self.assertRaisesRegex(ErroNota, "líquido da nota BM&F"):
            processar_textos_notas({"x.txt": texto})

    def test_rejects_position_trades_in_futures(self):
        operacoes = [linha.replace("DAY TRADE", "NORMAL") for linha in OPERACOES_BMF]
        textos = {"x.txt": nota_bmf(operacoes)}
        with self.assertRaisesRegex(ErroNota, "só day trade em futuros"):
            processar_textos_notas(textos)

    def test_rejects_bmf_note_without_summary(self):
        texto = "\n".join(OPERACOES_BMF + ["Data pregão", "17/12/2026"])
        with self.assertRaisesRegex(ErroNota, "resumo das operações BM&F"):
            processar_textos_notas({"x.txt": texto})


if __name__ == "__main__":
    unittest.main()
