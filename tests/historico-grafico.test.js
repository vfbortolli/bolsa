"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function iniciarHistorico(operacoes) {
    class Elemento {
        constructor() {
            this.children = [];
            this.listeners = {};
            this.attributes = {};
            this.value = "";
            this.textContent = "";
            this.hidden = false;
            this.classList = { add() {}, remove() {} };
        }
        addEventListener(tipo, callback) { this.listeners[tipo] = callback; }
        dispatch(tipo) { this.listeners[tipo](); }
        replaceChildren(...filhos) { this.children = filhos; }
        appendChild(filho) { this.children.push(filho); }
        append(...filhos) { this.children.push(...filhos); }
        add(filho) { this.children.push(filho); }
        setAttribute(chave, valor) { this.attributes[chave] = valor; }
        get options() { return this.children; }
    }

    class Opcao {
        constructor(text, value) {
            this.textContent = text;
            this.value = value;
        }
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
    const window = {
        location: { protocol: "file:" },
        localStorage: {
            getItem(chave) {
                if (chave === "calculadora-covered-call-historico-v1") return JSON.stringify(operacoes);
                return null;
            }
        },
        addEventListener() {}
    };
    const codigo = fs.readFileSync(path.join(__dirname, "..", "web", "historico.js"), "utf8");
    vm.runInNewContext(codigo, { document, window, Option: Opcao, Eventos: require("../web/eventos.js"), DayTrade: require("../web/daytrade.js") });
    return (id) => document.getElementById(id);
}

const operacoes = [
    { date: "2025-03-10", ticker: "TEST3", side: "V", quantity: 20, price: 14, value: 280, fees: 1 },
    { date: "2025-01-05", ticker: "TEST3", side: "C", quantity: 20, price: 10, value: 200, fees: 1 },
    { date: "2025-02-01", ticker: "OTHER3", side: "C", quantity: 10, price: 25, value: 250, fees: 1 }
];

test("gráfico aparece para o ativo selecionado, ordena negócios e respeita o filtro de operação", () => {
    const el = iniciarHistorico(operacoes);
    const grafico = el("grafico-historico");
    assert.equal(el("area-grafico-historico").hidden, true);

    el("filtro-ativo").value = "TEST3";
    el("filtro-ativo").dispatch("change");
    assert.equal(el("area-grafico-historico").hidden, false);
    assert.match(el("grafico-historico-descricao").textContent, /TEST3/);

    const marcadores = () => grafico.children.filter((item) =>
        item.attributes.class && item.attributes.class.startsWith("history-chart-point")
    );
    assert.deepEqual(Array.from(marcadores(), (item) => item.attributes.class), [
        "history-chart-point buy",
        "history-chart-point sell"
    ]);
    assert.match(marcadores()[0].children[0].textContent, /05\/01\/2025 · Compra/);
    assert.match(marcadores()[1].children[0].textContent, /10\/03\/2025 · Venda/);

    el("filtro-operacao").value = "C";
    el("filtro-operacao").dispatch("change");
    assert.deepEqual(Array.from(marcadores(), (item) => item.attributes.class), ["history-chart-point buy"]);

    el("filtro-operacao").value = "V";
    el("filtro-operacao").dispatch("change");
    assert.deepEqual(Array.from(marcadores(), (item) => item.attributes.class), ["history-chart-point sell"]);
});

test("gráfico selecionado mostra estado vazio quando o filtro de operação não encontra negócios", () => {
    const el = iniciarHistorico(operacoes);
    el("filtro-ativo").value = "OTHER3";
    el("filtro-operacao").value = "V";
    el("filtro-ativo").dispatch("change");

    assert.equal(el("painel-grafico-historico").hidden, false);
    assert.equal(el("area-grafico-historico").hidden, true);
    assert.equal(el("grafico-historico-vazio").hidden, false);
});
