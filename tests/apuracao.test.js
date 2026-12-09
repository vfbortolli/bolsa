"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calcular } = require("../web/apuracao.js");

const trade = (date, ticker, side, quantity, price, fees = 0) => ({
    date, ticker, market: "VISTA", side, quantity, price, value: quantity * price, fees
});
const base = {
    trades: [
        trade("2025-01-01", "TEST3", "C", 100, 100, 10),
        trade("2025-02-01", "TEST3", "V", 100, 120, 10)
    ],
    tipos: { TEST3: "acao" }, mes: "2025-02",
    vendasExternas: 0, ajusteAcoes: 0, ajusteEtf: 0, ajusteFii: 0,
    perdasComuns: 0, perdasFii: 0, irrf: 0, impostoPendente: 0
};

test("ações até o limite são isentas, considerando os custos de compra e venda", () => {
    const resultado = calcular(base);
    assert.equal(resultado.vendasAcoes, 12000);
    assert.equal(resultado.resultados.acao, 1980);
    assert.equal(resultado.ganhoIsento, 1980);
    assert.equal(resultado.total, 0);
});

test("aceita operações no mercado fracionário como operações à vista", () => {
    const resultado = calcular({ ...base, trades: base.trades.map((item) => ({ ...item, market: "FRACIONARIO" })) });
    assert.equal(resultado.ganhoIsento, 1980);
});

test("vendas externas alteram o limite e o imposto usa prejuízos, IRRF e saldo anterior", () => {
    const resultado = calcular({
        ...base, vendasExternas: 8000.01, ajusteAcoes: 20,
        perdasComuns: 1000, irrf: 5, impostoPendente: 3
    });
    assert.equal(resultado.ganhoIsento, 0);
    assert.equal(resultado.baseComum, 1000);
    assert.equal(resultado.impostoBruto, 150);
    assert.equal(resultado.total, 148);
});

test("ETFs de ações e FIIs são tributados separadamente e respeitam prejuízos distintos", () => {
    const resultado = calcular({
        ...base,
        trades: [
            ...base.trades,
            trade("2025-01-01", "FUND11", "C", 10, 10),
            trade("2025-02-01", "FUND11", "V", 10, 20),
            trade("2025-01-01", "ETFA11", "C", 10, 10),
            trade("2025-02-01", "ETFA11", "V", 10, 20)
        ],
        tipos: { TEST3: "acao", FUND11: "fii", ETFA11: "etf" },
        perdasComuns: 20, perdasFii: 40
    });
    assert.equal(resultado.baseComum, 80);
    assert.equal(resultado.baseFii, 60);
    assert.equal(resultado.total, 24);
});

test("prejuízo de ações isentas pode compensar ganho de ETF, sem consumir perdas anteriores em lucro isento", () => {
    const resultado = calcular({ ...base, ajusteAcoes: -2100, ajusteEtf: 200, perdasComuns: 50 });
    assert.equal(resultado.resultados.acao, -120);
    assert.equal(resultado.baseComum, 30);
    assert.equal(resultado.total, 4.5);
    const isento = calcular({ ...base, perdasComuns: 50 });
    assert.equal(isento.perdasComunsRestantes, 50);
});

test("bloqueia histórico antigo, mercados não abrangidos e possível day trade", () => {
    assert.throws(() => calcular({ ...base, trades: [{ ...base.trades[0], market: undefined }] }), /Reimporte/);
    assert.throws(() => calcular({ ...base, trades: [{ ...base.trades[0], market: "OPCAO" }] }), /fora do mercado/);
    assert.throws(() => calcular({ ...base, trades: [
        trade("2025-01-01", "TEST3", "C", 10, 10),
        trade("2025-01-01", "TEST3", "V", 10, 11)
    ] }), /day trade/);
    assert.throws(() => calcular({ ...base, tipos: {} }), /Classifique/);
});

test("rejeita vendas sem posição e soma imposto anterior inferior a dez reais", () => {
    assert.throws(() => calcular({ ...base, trades: [base.trades[1]] }), /Falta histórico/);
    assert.equal(calcular({ ...base, impostoPendente: 9.99 }).total, 9.99);
    assert.throws(() => calcular({ ...base, impostoPendente: 10 }), /inferior a R\$ 10/);
});

test("IRRF retido nas vendas do mês é somado ao IRRF informado e limitado ao imposto", () => {
    const comIrrf = {
        ...base,
        trades: [
            base.trades[0],
            { ...base.trades[1], irrf: 0.6 },
            { ...trade("2025-03-01", "TEST3", "C", 1, 1), irrf: 0 }
        ],
        vendasExternas: 8000.01
    };
    const resultado = calcular({ ...comIrrf, irrf: 1 });
    assert.equal(resultado.irrfNotas, 0.6);
    assert.equal(resultado.irrfUsado, 1.6);
    assert.equal(resultado.impostoMes, 295.4);
    assert.equal(calcular({ ...comIrrf, mes: "2025-03", vendasExternas: 0 }).irrfNotas, 0);
});

test("históricos antigos sem IRRF separado continuam aceitos", () => {
    assert.equal(calcular({ ...base, vendasExternas: 8000.01 }).irrfNotas, 0);
});
