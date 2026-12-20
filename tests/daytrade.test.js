"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const DayTrade = require("../web/daytrade.js");
const { calcular } = require("../web/apuracao.js");

const operacao = (side, adjustment) => ({ side, contract: "WIN Z26", quantity: 1, price: 165000, adjustment });
const dia = (date, gross, fees, taxes, irrf) => ({
    date, market: "BMF", trades: [operacao("C", gross), operacao("V", 0)],
    gross, fees, taxes, irrf, net: Math.round((gross - fees - taxes) * 100) / 100
});
// Notas de dezembro/2026: perda no dia 10 e ganho no dia 17.
const dezembro = [dia("2026-12-10", -1, 7.5, 0.6, 0), dia("2026-12-17", 67, 7.5, 0.6, 0.59)];

test("valida os pregões e recusa dados incoerentes", () => {
    assert.equal(DayTrade.validar(dezembro), dezembro);
    assert.deepEqual(DayTrade.validar([]), []);
    const invalidos = [
        null,
        [{ ...dezembro[0], market: "VISTA" }],
        [{ ...dezembro[0], trades: [] }],
        [{ ...dezembro[0], net: 10 }],
        [{ ...dezembro[0], fees: -1, net: -1 + 1 - 0.6 }],
        [{ ...dezembro[0], date: "2026-02-30" }],
        [{ ...dezembro[0], trades: [{ ...operacao("X", 1) }] }]
    ];
    invalidos.forEach((dados) => assert.throws(() => DayTrade.validar(dados), TypeError));
});

test("resume o mês com taxas, IRRF e IR de 20%", () => {
    const [mes] = DayTrade.resumoMensal(dezembro);
    assert.deepEqual(mes, {
        mes: "2026-12", pregoes: 2, operacoes: 4, bruto: 66, custos: 15, impostos: 1.2,
        liquido: 49.8, perdasAnteriores: 0, base: 49.8, imposto: 9.96, irrf: 0.59,
        impostoAposIrrf: 9.37, perdasRestantes: 0
    });
});

test("prejuízo de day trade é transportado e compensa ganhos seguintes", () => {
    const meses = DayTrade.resumoMensal([
        dia("2027-02-10", 30, 0, 0, 0.3),
        dia("2027-01-10", -50, 0, 0, 0)
    ]);
    assert.deepEqual(meses.map((mes) => [mes.mes, mes.base, mes.perdasRestantes]), [
        ["2027-01", 0, 50],
        ["2027-02", 0, 20]
    ]);
});

test("apuração soma day trade ao DARF 6015 e acumula imposto inferior a R$ 10", () => {
    const resultado = calcular({ trades: [], tipos: {}, dayTrades: dezembro, mes: "2026-12" });
    assert.equal(resultado.resultadoDayTrade, 49.8);
    assert.equal(resultado.baseDayTrade, 49.8);
    assert.equal(resultado.impostoBruto, 9.96);
    assert.equal(resultado.irrfDayTrade, 0.59);
    assert.equal(resultado.total, 9.37);
    assert.equal(resultado.darf, null);
    assert.equal(resultado.impostoAcumulado, 9.37);

    const janeiro = calcular({
        trades: [], tipos: {}, mes: "2027-01",
        dayTrades: [...dezembro, dia("2027-01-12", 10, 0, 0, 0.1)]
    });
    assert.equal(janeiro.impostoAnterior, 9.37);
    assert.deepEqual(janeiro.darf, { codigo: "6015", periodoApuracao: "2027-01-31", vencimento: "2027-02-26", valor: 11.27 });
});

test("prejuízo de day trade não compensa ganho comum, e vice-versa", () => {
    const trade = (date, side, quantity, price) => ({
        date, ticker: "TEST3", market: "VISTA", side, quantity, price, value: quantity * price, fees: 0, irrf: 0
    });
    const resultado = calcular({
        trades: [trade("2025-01-02", "C", 300, 100), trade("2025-01-20", "V", 300, 110)],
        tipos: { TEST3: "acao" },
        dayTrades: [dia("2025-01-10", -500, 0, 0, 0)],
        mes: "2025-01"
    });
    assert.equal(resultado.baseComum, 3000);
    assert.equal(resultado.baseDayTrade, 0);
    assert.equal(resultado.perdasDayTradeRestantes, 500);
    assert.equal(resultado.impostoBruto, 450);
});

test("IRRF de day trade compensa imposto de operações comuns no ano", () => {
    const trade = (date, side, quantity, price) => ({
        date, ticker: "TEST3", market: "VISTA", side, quantity, price, value: quantity * price, fees: 0, irrf: 0
    });
    const resultado = calcular({
        trades: [trade("2025-01-02", "C", 300, 100), trade("2025-01-20", "V", 300, 110)],
        tipos: { TEST3: "acao" },
        dayTrades: [dia("2025-01-10", -1, 0, 0, 2)],
        mes: "2025-01"
    });
    assert.equal(resultado.irrfUsado, 2);
    assert.equal(resultado.total, 448);
});
