"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calcular, vencimento, periodoApuracao } = require("../web/apuracao.js");

const trade = (date, ticker, side, quantity, price, fees = 0, irrf = 0) => ({
    date, ticker, market: "VISTA", side, quantity, price, value: quantity * price, fees, irrf
});
const base = {
    trades: [
        trade("2025-01-01", "TEST3", "C", 100, 100, 10),
        trade("2025-02-03", "TEST3", "V", 100, 120, 10)
    ],
    tipos: { TEST3: "acao" }, mes: "2025-02"
};

test("ações até o limite são isentas, considerando os custos de compra e venda", () => {
    const resultado = calcular(base);
    assert.equal(resultado.vendasAcoes, 12000);
    assert.equal(resultado.resultados.acao, 1980);
    assert.equal(resultado.ganhoIsento, 1980);
    assert.equal(resultado.total, 0);
    assert.equal(resultado.darf, null);
});

test("aceita operações no mercado fracionário como operações à vista", () => {
    const resultado = calcular({ ...base, trades: base.trades.map((item) => ({ ...item, market: "FRACIONARIO" })) });
    assert.equal(resultado.ganhoIsento, 1980);
});

test("vendas acima do limite geram DARF com código, período e vencimento", () => {
    const resultado = calcular({
        ...base,
        trades: [trade("2025-01-01", "TEST3", "C", 200, 100), trade("2025-02-03", "TEST3", "V", 200, 110)]
    });
    assert.equal(resultado.ganhoIsento, 0);
    assert.equal(resultado.baseComum, 2000);
    assert.deepEqual(resultado.darf, {
        codigo: "6015", periodoApuracao: "2025-02-28", vencimento: "2025-03-31", valor: 300
    });
});

test("ETFs de ações e FIIs são tributados separadamente", () => {
    const resultado = calcular({
        ...base,
        trades: [
            ...base.trades,
            trade("2025-01-01", "FUND11", "C", 10, 10),
            trade("2025-02-03", "FUND11", "V", 10, 20),
            trade("2025-01-01", "ETFA11", "C", 10, 10),
            trade("2025-02-03", "ETFA11", "V", 10, 20)
        ],
        tipos: { TEST3: "acao", FUND11: "fii", ETFA11: "etf" }
    });
    assert.equal(resultado.baseComum, 100);
    assert.equal(resultado.baseFii, 100);
    assert.equal(resultado.total, 35);
});

test("prejuízos são transportados automaticamente e separados entre comuns e FII", () => {
    const tipos = { ETFA11: "etf", FUND11: "fii" };
    const trades = [
        trade("2025-01-02", "ETFA11", "C", 100, 10),
        trade("2025-01-02", "FUND11", "C", 100, 10),
        trade("2025-02-03", "ETFA11", "V", 50, 8),   // -100 comum
        trade("2025-02-03", "FUND11", "V", 50, 6),   // -200 FII
        trade("2025-04-01", "ETFA11", "V", 50, 14),  // +200 comum
        trade("2025-04-01", "FUND11", "V", 50, 13)   // +150 FII
    ];
    const fevereiro = calcular({ trades, tipos, mes: "2025-02" });
    assert.equal(fevereiro.perdasComunsRestantes, 100);
    assert.equal(fevereiro.perdasFiiRestantes, 200);
    const abril = calcular({ trades, tipos, mes: "2025-04" });
    assert.equal(abril.perdasComunsAnteriores, 100);
    assert.equal(abril.perdasFiiAnteriores, 200);
    assert.equal(abril.baseComum, 100);
    assert.equal(abril.baseFii, 0);
    assert.equal(abril.perdasFiiRestantes, 50);
    assert.equal(abril.total, 15);
});

test("prejuízo em ações em mês isento é compensável; lucro isento não consome prejuízo", () => {
    const tipos = { TEST3: "acao", ETFA11: "etf" };
    const trades = [
        trade("2025-01-02", "TEST3", "C", 200, 10),
        trade("2025-01-02", "ETFA11", "C", 100, 10),
        trade("2025-02-03", "TEST3", "V", 100, 9),   // -100 em mês isento
        trade("2025-03-03", "TEST3", "V", 100, 15),  // +500 isento
        trade("2025-04-01", "ETFA11", "V", 100, 12)  // +200 ETF
    ];
    assert.equal(calcular({ trades, tipos, mes: "2025-03" }).perdasComunsRestantes, 100);
    const abril = calcular({ trades, tipos, mes: "2025-04" });
    assert.equal(abril.baseComum, 100);
    assert.equal(abril.total, 15);
});

test("imposto inferior a R$ 10 é acumulado até atingir o mínimo", () => {
    const tipos = { ETFA11: "etf" };
    const trades = [
        trade("2025-01-02", "ETFA11", "C", 300, 10),
        trade("2025-02-03", "ETFA11", "V", 100, 10.4), // 40 -> 6,00
        trade("2025-03-03", "ETFA11", "V", 100, 10.3), // 30 -> 4,50
        trade("2025-05-02", "ETFA11", "V", 100, 10.1)  // 10 -> 1,50
    ];
    const fevereiro = calcular({ trades, tipos, mes: "2025-02" });
    assert.equal(fevereiro.total, 6);
    assert.equal(fevereiro.darf, null);
    assert.equal(fevereiro.impostoAcumulado, 6);
    const marco = calcular({ trades, tipos, mes: "2025-03" });
    assert.equal(marco.impostoAnterior, 6);
    assert.equal(marco.darf.valor, 10.5);
    assert.equal(calcular({ trades, tipos, mes: "2025-04" }).impostoAnterior, 0);
    assert.equal(calcular({ trades, tipos, mes: "2025-05" }).total, 1.5);
});

test("mês sem vendas mantém imposto acumulado e prejuízos", () => {
    const tipos = { ETFA11: "etf" };
    const trades = [trade("2025-01-02", "ETFA11", "C", 100, 10), trade("2025-02-03", "ETFA11", "V", 100, 10.4)];
    const abril = calcular({ trades, tipos, mes: "2025-04" });
    assert.equal(abril.impostoAnterior, 6);
    assert.equal(abril.total, 6);
});

test("IRRF não utilizado é compensado nos meses seguintes do mesmo ano, mas não no ano seguinte", () => {
    const tipos = { TEST3: "acao", ETFA11: "etf" };
    const trades = [
        trade("2025-01-02", "TEST3", "C", 100, 100),
        trade("2025-01-02", "ETFA11", "C", 300, 10),
        trade("2025-02-03", "TEST3", "V", 100, 100, 0, 0.6),  // isento, IRRF retido
        trade("2025-03-03", "ETFA11", "V", 100, 11),         // 100 -> 15,00
        trade("2025-12-01", "TEST3", "C", 1, 1),
        trade("2025-12-02", "TEST3", "V", 1, 1, 0, 0.4),
        trade("2026-01-05", "ETFA11", "V", 100, 11)          // 100 -> 15,00
    ];
    const fevereiro = calcular({ trades, tipos, mes: "2025-02" });
    assert.equal(fevereiro.irrfNotas, 0.6);
    assert.equal(fevereiro.irrfUsado, 0);
    assert.equal(fevereiro.irrfRestante, 0.6);
    const marco = calcular({ trades, tipos, mes: "2025-03" });
    assert.equal(marco.irrfAnterior, 0.6);
    assert.equal(marco.irrfUsado, 0.6);
    assert.equal(marco.darf.valor, 14.4);
    assert.equal(calcular({ trades, tipos, mes: "2025-12" }).irrfRestante, 0.4);
    const janeiro = calcular({ trades, tipos, mes: "2026-01" });
    assert.equal(janeiro.irrfAnterior, 0);
    assert.equal(janeiro.darf.valor, 15);
});

test("vencimento pula feriados bancários nacionais e o 31/12", () => {
    assert.equal(vencimento("2026-11"), "2026-12-30"); // 31/12 sem expediente bancário
    assert.equal(vencimento("2027-11"), "2027-12-30");
    assert.equal(vencimento("2028-01"), "2028-02-25"); // Carnaval em 28 e 29/02/2028
    assert.equal(vencimento("2029-02"), "2029-03-29"); // Sexta-feira Santa em 30/03/2029
    assert.equal(vencimento("2029-04"), "2029-05-30"); // Corpus Christi em 31/05/2029
    assert.equal(vencimento("2025-10"), "2025-11-28"); // 30/11/2025 é domingo
});

test("vencimento é o último dia útil do mês seguinte", () => {
    assert.equal(vencimento("2025-04"), "2025-05-30"); // 31/05/2025 é sábado
    assert.equal(vencimento("2025-07"), "2025-08-29"); // 31/08/2025 é domingo
    assert.equal(vencimento("2025-12"), "2026-01-30"); // 31/01/2026 é sábado
    assert.equal(vencimento("2024-01"), "2024-02-29");
    assert.equal(periodoApuracao("2024-02"), "2024-02-29");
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

test("rejeita vendas sem posição, mês inválido e mês anterior às operações", () => {
    assert.throws(() => calcular({ ...base, trades: [base.trades[1]] }), /Falta histórico/);
    assert.throws(() => calcular({ ...base, mes: "2025-13" }), /mês válido/);
    assert.throws(() => calcular({ ...base, mes: "2024-12" }), /Não há operações/);
});

test("históricos antigos sem IRRF separado continuam aceitos", () => {
    const semIrrf = base.trades.map(({ irrf, ...item }) => item);
    assert.equal(calcular({ ...base, trades: semIrrf }).irrfNotas, 0);
});
