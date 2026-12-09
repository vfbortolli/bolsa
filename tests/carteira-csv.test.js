"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { lerCarteiraCsv } = require("../web/carteira-csv.js");

test("lê carteira CSV com cabeçalho brasileiro, BOM e vírgula decimal", () => {
    const carteira = lerCarteiraCsv("\uFEFFativo;preco_medio\r\nBBAS3;17,93\r\nITUB4;39,43\r\n");

    assert.deepEqual(carteira, [
        { ativo: "BBAS3", precoMedio: 17.93 },
        { ativo: "ITUB4", precoMedio: 39.43 }
    ]);
});

test("lê quantidade opcional no CSV de posições", () => {
    const carteira = lerCarteiraCsv("ativo;preco_medio;quantidade\nBBAS3;17,20;580\n");

    assert.deepEqual(carteira, [
        { ativo: "BBAS3", precoMedio: 17.2, quantidade: 580 }
    ]);
});

test("rejeita cabeçalho inválido, linhas incompletas e tickers duplicados", () => {
    assert.throws(() => lerCarteiraCsv("nome;valor\nBBAS3;17,93"), /Use as colunas/);
    assert.throws(() => lerCarteiraCsv("ativo;preco_medio\nBBAS3"), /quantidade incorreta/);
    assert.throws(() => lerCarteiraCsv("ativo;preco_medio\nBBAS3;17,93\nBBAS3;18,00"), /aparece mais de uma vez/);
    assert.throws(() => lerCarteiraCsv("ativo;preco_medio;quantidade\nBBAS3;17,20;0"), /Quantidade inválida/);
});
