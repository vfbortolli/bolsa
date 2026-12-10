"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function iniciarDashboard(carteira, cotacoes, { confirmar = true } = {}) {
    class Elemento {
        constructor() {
            this.children = [];
            this.listeners = {};
            this.value = "";
            this.textContent = "";
            this.hidden = false;
            this.attributes = {};
            this.dataset = {};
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
        setAttribute(chave, valor) { this.attributes[chave] = valor; }
        click() { if (this.listeners.click) this.listeners.click(); }
        get cells() { return this.children; }
    }

    const elementos = new Map();
    const document = {
        getElementById(id) {
            if (!elementos.has(id)) elementos.set(id, new Elemento());
            return elementos.get(id);
        },
        createElement() { return new Elemento(); },
        createElementNS() { return new Elemento(); }
    };
    const dados = new Map([
        ["calculadora-covered-call-carteira-v1", JSON.stringify(carteira)],
        ["calculadora-covered-call-cotacoes-v1", JSON.stringify(cotacoes)]
    ]);
    const window = {
        location: { protocol: "http:" },
        localStorage: {
            getItem: (chave) => dados.get(chave) ?? null,
            setItem: (chave, valor) => dados.set(chave, String(valor))
        },
        confirm: () => confirmar,
        addEventListener() {}
    };
    const codigo = fs.readFileSync(path.join(__dirname, "..", "web", "carteira-dashboard.js"), "utf8");
    vm.runInNewContext(codigo, {
        document, window, CarteiraCsv: require("../web/carteira-csv.js"),
        Option: class { constructor(text, value) { this.text = text; this.value = value; } }
    });
    const el = (id) => document.getElementById(id);
    el.carteira = () => JSON.parse(dados.get("calculadora-covered-call-carteira-v1"));
    return el;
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

const linhaDe = (el, ticker) => el("lista-posicoes").children.find((linha) =>
    linha.children[0].textContent === ticker || linha.children[0].children[0]?.textContent === ticker);
const ACOES = { Editar: "editar", Excluir: "excluir", Salvar: "salvar", Cancelar: "cancelar" };
const botao = (linha, nome) => linha.children.at(-1).children.find((item) => item.dataset.acao === ACOES[nome]);

test("cada linha tem editar e excluir, e a edição salva quantidade e PM na própria tabela", () => {
    const el = iniciarDashboard(carteira, cotacoes);
    botao(linhaDe(el, "PETR4"), "Editar").click();
    const edicao = el("lista-posicoes").children.find((linha) => linha.classList.contains("editing"));
    assert.ok(edicao);
    edicao.children[2].children[0].value = "200";
    edicao.children[3].children[0].value = "31,5";
    botao(edicao, "Salvar").click();
    const petr4 = el.carteira().find((item) => item.ativo === "PETR4");
    assert.deepEqual(petr4, { ativo: "PETR4", precoMedio: 31.5, quantidade: 200, origemPm: "Editado manualmente" });
    assert.equal(el("lista-posicoes").children.some((linha) => linha.classList.contains("editing")), false);
    assert.equal(el("status-carteira").textContent, "PETR4 atualizado.");
});

test("editar só a quantidade preserva a origem do PM e quantidade vazia é aceita", () => {
    const el = iniciarDashboard([{ ativo: "BBAS3", precoMedio: 10, quantidade: 10, origemPm: "notas XP" }], []);
    botao(linhaDe(el, "BBAS3"), "Editar").click();
    const edicao = el("lista-posicoes").children[0];
    edicao.children[2].children[0].value = "";
    botao(edicao, "Salvar").click();
    assert.deepEqual(el.carteira(), [{ ativo: "BBAS3", precoMedio: 10, origemPm: "notas XP" }]);
});

test("adicionar cria uma linha nova no topo, valida e recusa tickers repetidos", () => {
    const el = iniciarDashboard(carteira, cotacoes);
    el("adicionar-ativo").click();
    const nova = el("lista-posicoes").children[0];
    assert.equal(nova.classList.contains("editing"), true);
    assert.equal(el("adicionar-ativo").disabled, true);
    const [ticker, quantidade, preco] = [nova.children[0], nova.children[2], nova.children[3]].map((td) => td.children[0]);

    ticker.value = "bbas3";
    preco.value = "12";
    botao(nova, "Salvar").click();
    assert.match(el("status-carteira").textContent, /já está na carteira/);
    assert.equal(el.carteira().length, 6);

    ticker.value = "taee11";
    preco.value = "0";
    botao(nova, "Salvar").click();
    assert.match(el("status-carteira").textContent, /preço médio maior que zero/);

    preco.value = "35.2";
    quantidade.value = "100";
    botao(nova, "Salvar").click();
    assert.deepEqual(el.carteira().at(-1), { ativo: "TAEE11", precoMedio: 35.2, quantidade: 100, origemPm: "Editado manualmente" });
    assert.equal(el("adicionar-ativo").disabled, false);
});

test("cancelar descarta a edição e excluir pede confirmação", () => {
    const el = iniciarDashboard(carteira, cotacoes);
    botao(linhaDe(el, "VALE3"), "Editar").click();
    botao(el("lista-posicoes").children.find((linha) => linha.classList.contains("editing")), "Cancelar").click();
    assert.equal(el.carteira().length, 6);
    botao(linhaDe(el, "VALE3"), "Excluir").click();
    assert.equal(el.carteira().some((item) => item.ativo === "VALE3"), false);
    assert.equal(el("lista-posicoes").children.length, 5);

    const recusado = iniciarDashboard(carteira, cotacoes, { confirmar: false });
    botao(linhaDe(recusado, "VALE3"), "Excluir").click();
    assert.equal(recusado("lista-posicoes").children.length, 6);
});

test("importar CSV mescla com a carteira e mantém a quantidade existente", async () => {
    const el = iniciarDashboard([{ ativo: "BBAS3", precoMedio: 10, quantidade: 10 }], []);
    el("arquivo-carteira").files = [{ text: async () => "ativo;preco_medio\nBBAS3;11,5\nHGLG11;150" }];
    await el("arquivo-carteira").listeners.change();
    assert.deepEqual(el.carteira(), [
        { ativo: "BBAS3", precoMedio: 11.5, quantidade: 10, origemPm: "CSV importado" },
        { ativo: "HGLG11", precoMedio: 150, origemPm: "CSV importado" }
    ]);
    assert.equal(el("status-carteira").textContent, "2 ativo(s) importado(s) do CSV.");
});
