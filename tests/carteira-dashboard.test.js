"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function iniciarDashboard(carteira, cotacoes) {
    class Elemento {
        constructor() {
            this.children = [];
            this.listeners = {};
            this.value = "";
            this.textContent = "";
            this.hidden = false;
            const classes = new Set();
            this.classList = {
                add: (...nomes) => nomes.forEach((nome) => classes.add(nome)),
                remove: (...nomes) => nomes.forEach((nome) => classes.delete(nome)),
                contains: (nome) => classes.has(nome)
            };
        }
        addEventListener(tipo, callback) { this.listeners[tipo] = callback; }
        dispatch(tipo) { this.listeners[tipo](); }
        replaceChildren() { this.children = []; }
        appendChild(filho) { this.children.push(filho); }
        add(filho) { this.children.push(filho); }
        setAttribute() {}
        get cells() { return this.children; }
    }

    const elementos = new Map();
    const document = {
        getElementById(id) {
            if (!elementos.has(id)) elementos.set(id, new Elemento());
            return elementos.get(id);
        },
        createElement() { return new Elemento(); }
    };
    const dados = new Map([
        ["calculadora-covered-call-carteira-v1", JSON.stringify(carteira)],
        ["calculadora-covered-call-cotacoes-v1", JSON.stringify(cotacoes)]
    ]);
    const window = {
        location: { protocol: "http:" },
        localStorage: { getItem: (chave) => dados.get(chave) ?? null },
        addEventListener() {}
    };
    const codigo = fs.readFileSync(path.join(__dirname, "..", "web", "carteira-dashboard.js"), "utf8");
    vm.runInNewContext(codigo, { document, window, Option: class { constructor(text, value) { this.text = text; this.value = value; } } });
    return (id) => document.getElementById(id);
}

const carteira = [
    { ativo: "BBAS3", precoMedio: 10, quantidade: 10 },
    { ativo: "ITUB4", precoMedio: 20, quantidade: 5 },
    { ativo: "HGLG11", precoMedio: 100, quantidade: 2 },
    { ativo: "VALE3", precoMedio: 5, quantidade: 1 },
    { ativo: "PETR4", precoMedio: 10 },
    { ativo: "BBDC3", precoMedio: 10, quantidade: 1 }
];
const cotacoes = [
    ["BBAS3", 12], ["ITUB4", 15], ["HGLG11", 110], ["VALE3", 5], ["PETR4", 12]
].map(([ativo, price]) => ({
    requestedSymbol: ativo, symbol: ativo, price, time: "2026-01-01T12:00:00Z"
}));
const moeda = (valor) => valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

test("totais incluem apenas posições calculáveis e indicam dados incompletos", () => {
    const el = iniciarDashboard(carteira, cotacoes);
    assert.equal(el("lista-posicoes").children.length, 6);
    assert.equal(el("total-valor-atual").textContent, moeda(420));
    assert.equal(el("total-resultado").textContent, moeda(15));
    assert.equal(el("total-incompleto").hidden, false);
    assert.equal(el("total-resultado").classList.contains("quote-positive"), true);
});

test("filtros combinados atualizam linhas e somas sem alterar a simulação", () => {
    const el = iniciarDashboard(carteira, cotacoes);
    el("resultado-simulacao").hidden = false;
    el("filtro-tipo").value = "Ação";
    el("filtro-tipo").dispatch("change");
    el("filtro-resultado").value = "negativo";
    el("filtro-resultado").dispatch("change");
    assert.equal(el("lista-posicoes").children.length, 1);
    assert.equal(el("total-valor-atual").textContent, moeda(75));
    assert.equal(el("total-resultado").textContent, moeda(-25));
    assert.equal(el("total-resultado").classList.contains("quote-negative"), true);
    assert.equal(el("total-incompleto").hidden, true);
    assert.equal(el("resultado-simulacao").hidden, false);

    el("filtro-ativo").value = "bba";
    el("filtro-ativo").dispatch("input");
    assert.equal(el("lista-posicoes").children.length, 0);
    assert.equal(el("sem-resultados").hidden, false);
    assert.equal(el("total-posicoes").hidden, true);

    el("filtro-resultado").value = "positivo";
    el("filtro-resultado").dispatch("change");
    assert.equal(el("lista-posicoes").children.length, 1);
    assert.equal(el("total-resultado").textContent, moeda(20));
});

test("resultados nulos e indisponíveis não entram nos filtros de sinal", () => {
    const el = iniciarDashboard(carteira, cotacoes);
    el("filtro-resultado").value = "positivo";
    el("filtro-resultado").dispatch("change");
    assert.equal(el("lista-posicoes").children.length, 2);
    assert.equal(el("total-resultado").textContent, moeda(40));

    el("filtro-resultado").value = "";
    el("filtro-resultado").dispatch("change");
    el("filtro-ativo").value = "PETR";
    el("filtro-ativo").dispatch("input");
    assert.equal(el("total-valor-atual").textContent, "—");
    assert.equal(el("total-resultado").textContent, "—");
    assert.equal(el("total-incompleto").hidden, false);
});
