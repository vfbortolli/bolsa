"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validarEventos, percorrer, carteira } = require("../web/eventos.js");
const { calcular } = require("../web/apuracao.js");

const trade = (date, ticker, side, quantity, price, fees = 0) => ({
    date, ticker, market: "VISTA", side, quantity, price, value: quantity * price, fees, irrf: 0
});
const conversaoCopel = { tipo: "conversao", data: "2025-12-19", origem: "CPLE6", destino: "CPLE3", fator: 1, dinheiroPorUnidade: 0.7749 };
const liquidacaoRbrr = {
    tipo: "liquidacao", data: "2026-12-07", origem: "RBRR11", destino: "PCIP11",
    fator: 0.97470380, custoUnitario: 68.60, leilao: null
};

test("conversão leva o custo total ao destino e trata o dinheiro como venda com custo zero", () => {
    const trades = [trade("2024-03-01", "CPLE6", "C", 480, 12.42)];
    const [posicao] = carteira(trades, [conversaoCopel]);
    assert.equal(posicao.ativo, "CPLE3");
    assert.equal(posicao.quantidade, 480);
    assert.ok(Math.abs(posicao.precoMedio - 12.42) < 1e-9);
    assert.equal(posicao.origemPm, "notas XP e eventos");
    const { vendas, efeitos } = percorrer({ trades, eventos: [conversaoCopel] });
    assert.deepEqual(vendas, [{ data: "2025-12-19", ticker: "CPLE6", valor: 371.95, resultado: 371.95, irrf: 0 }]);
    assert.equal(efeitos.get(conversaoCopel).dinheiro, 371.95);
});

test("dinheiro da conversão entra nas vendas de ações do mês e pode ser isento", () => {
    const trades = [trade("2024-03-01", "CPLE6", "C", 480, 12.42)];
    const tipos = { CPLE6: "acao", CPLE3: "acao" };
    const dezembro = calcular({ trades, eventos: [conversaoCopel], tipos, mes: "2025-12" });
    assert.equal(dezembro.vendasAcoes, 371.95);
    assert.equal(dezembro.ganhoIsento, 371.95);
    assert.equal(dezembro.total, 0);
});

test("dinheiro da conversão soma ao limite de R$ 20 mil com outras vendas de ações", () => {
    const trades = [
        trade("2024-03-01", "CPLE6", "C", 480, 12.42),
        trade("2025-01-02", "TEST3", "C", 1000, 19.8),
        trade("2025-12-01", "TEST3", "V", 1000, 19.8)
    ];
    const tipos = { CPLE6: "acao", CPLE3: "acao", TEST3: "acao" };
    const dezembro = calcular({ trades, eventos: [conversaoCopel], tipos, mes: "2025-12" });
    assert.equal(dezembro.vendasAcoes, 20171.95);
    assert.equal(dezembro.ganhoIsento, 0);
    assert.equal(dezembro.baseComum, 371.95);
});

test("vendas do destino depois da conversão usam o custo herdado", () => {
    const trades = [
        trade("2024-03-01", "CPLE6", "C", 480, 12.42),
        trade("2026-02-02", "CPLE3", "V", 480, 15)
    ];
    const { vendas } = percorrer({ trades, eventos: [conversaoCopel] });
    assert.ok(Math.abs(vendas[1].resultado - 480 * (15 - 12.42)) < 1e-6);
    assert.deepEqual(carteira(trades, [conversaoCopel]), []);
});

test("liquidação encerra a origem fora da apuração e cria o destino ao custo informado", () => {
    const trades = [trade("2025-05-02", "RBRR11", "C", 100, 90)];
    const [posicao] = carteira(trades, [liquidacaoRbrr]);
    assert.equal(posicao.ativo, "PCIP11");
    assert.equal(posicao.quantidade, 97);
    assert.ok(Math.abs(posicao.precoMedio - 68.6) < 1e-9);
    const { vendas, efeitos } = percorrer({ trades, eventos: [liquidacaoRbrr] });
    assert.deepEqual(vendas, []);
    assert.equal(efeitos.get(liquidacaoRbrr).fracao, 0.47038);
    const tipos = { RBRR11: "fii", PCIP11: "fii" };
    const dezembro = calcular({ trades, eventos: [liquidacaoRbrr], tipos, mes: "2026-12" });
    assert.equal(dezembro.resultados.fii, 0);
    assert.equal(dezembro.total, 0);
});

test("leilão da fração é venda comum de FII com o custo unitário do evento", () => {
    const trades = [trade("2025-05-02", "RBRR11", "C", 100, 90)];
    const evento = { ...liquidacaoRbrr, leilao: { data: "2027-01-15", valor: 40 } };
    const tipos = { RBRR11: "fii", PCIP11: "fii" };
    const janeiro = calcular({ trades, eventos: [evento], tipos, mes: "2027-01" });
    assert.equal(janeiro.resultados.fii, 7.73);
    assert.equal(janeiro.baseFii, 7.73);
    assert.equal(calcular({ trades, eventos: [evento], tipos, mes: "2026-12" }).resultados.fii, 0);
});

test("eventos posteriores ao mês apurado são ignorados", () => {
    const trades = [trade("2024-03-01", "CPLE6", "C", 480, 12.42)];
    const novembro = calcular({ trades, eventos: [conversaoCopel], tipos: { CPLE6: "acao", CPLE3: "acao" }, mes: "2025-11" });
    assert.equal(novembro.vendasAcoes, 0);
});

test("exige posição de origem, quantidade inteira na conversão e classificação do destino", () => {
    assert.throws(() => carteira([trade("2024-03-01", "TEST3", "C", 1, 1)], [conversaoCopel]), /Não há posição de CPLE6/);
    assert.throws(
        () => carteira([trade("2024-03-01", "CPLE6", "C", 3, 10)], [{ ...conversaoCopel, fator: 0.5 }]),
        /fração/
    );
    const trades = [trade("2024-03-01", "CPLE6", "C", 480, 12.42), trade("2026-02-02", "CPLE3", "V", 10, 15)];
    assert.throws(() => calcular({ trades, eventos: [conversaoCopel], tipos: { CPLE6: "acao" }, mes: "2026-02" }), /Classifique CPLE3/);
});

test("valida o formato dos eventos", () => {
    assert.deepEqual(validarEventos([conversaoCopel, liquidacaoRbrr]), [conversaoCopel, liquidacaoRbrr]);
    assert.throws(() => validarEventos({}), /inválidos/);
    assert.throws(() => validarEventos([{ ...conversaoCopel, tipo: "x" }]), /tipo/);
    assert.throws(() => validarEventos([{ ...conversaoCopel, data: "2025-02-30" }]), /data/);
    assert.throws(() => validarEventos([{ ...conversaoCopel, destino: "CPLE6" }]), /diferentes/);
    assert.throws(() => validarEventos([{ ...conversaoCopel, fator: 0 }]), /proporção/);
    assert.throws(() => validarEventos([{ ...conversaoCopel, dinheiroPorUnidade: -1 }]), /dinheiro/);
    assert.throws(() => validarEventos([{ ...liquidacaoRbrr, custoUnitario: 0 }]), /custo/);
    assert.throws(() => validarEventos([{ ...liquidacaoRbrr, leilao: { data: "2026-12-01", valor: 10 } }]), /leilão/);
    assert.throws(() => validarEventos([{ ...liquidacaoRbrr, leilao: { data: "2026-12-20", valor: 0 } }]), /leilão/);
});

test("carteira sem eventos usa custo médio ponderado com taxas e acusa venda sem histórico", () => {
    const trades = [
        trade("2025-01-01", "BBAS3", "C", 100, 10, 2.36 * 1000 / 1200),
        trade("2025-01-01", "XPLG11", "C", 10, 20, 2.36 * 200 / 1200),
        trade("2025-01-02", "BBAS3", "V", 40, 12, 1.12),
        trade("2025-01-03", "BBAS3", "C", 40, 13, 1.26)
    ];
    const posicoes = Object.fromEntries(carteira(trades, []).map((item) => [item.ativo, item]));
    assert.equal(posicoes.BBAS3.quantidade, 100);
    assert.ok(Math.abs(posicoes.BBAS3.precoMedio - 11.2244) < 1e-9);
    assert.ok(Math.abs(posicoes.XPLG11.precoMedio - 20.039333333333334) < 1e-9);
    assert.equal(posicoes.BBAS3.origemPm, "notas XP");

    assert.deepEqual(carteira([...trades, trade("2025-01-04", "XPLG11", "V", 10, 21)], []).map((item) => item.ativo), ["BBAS3"]);
    assert.throws(
        () => carteira([trade("2025-01-01", "BBAS3", "V", 1, 10)], []),
        /Falta histórico de compras para BBAS3: a venda de 01\/01\/2025/
    );
});
