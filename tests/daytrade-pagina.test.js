"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

class Elemento {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.listeners = {};
        this.value = "";
        this.textContent = "";
        this.hidden = false;
        this.className = "";
    }
    addEventListener(tipo, callback) { this.listeners[tipo] = callback; }
    replaceChildren(...filhos) { this.children = filhos; }
    appendChild(filho) { this.children.push(filho); }
    append(...filhos) { this.children.push(...filhos); }
    add(filho) { this.children.push(filho); }
    get options() { return this.children; }
    textos() { return [this.textContent, ...this.children.flatMap((filho) => filho.textos ? filho.textos() : [])].filter(Boolean); }
}

function iniciar(armazenado) {
    const elementos = new Map();
    const document = {
        getElementById(id) {
            if (!elementos.has(id)) elementos.set(id, new Elemento("div"));
            return elementos.get(id);
        },
        createElement: (tag) => new Elemento(tag)
    };
    const window = {
        localStorage: { getItem: (chave) => (chave in armazenado ? armazenado[chave] : null) },
        addEventListener() {}
    };
    const contexto = {
        document, window,
        Option: class { constructor(t, v) { this.textContent = t; this.value = v; } },
        DayTrade: require("../web/daytrade.js")
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "web", "daytrade-pagina.js"), "utf8"), contexto);
    return (id) => document.getElementById(id);
}

const CHAVE = "calculadora-covered-call-daytrade-v1";
const dias = [
    { date: "2026-12-10", market: "BMF", trades: [{ side: "C", contract: "WIN Z26", quantity: 1, price: 165570, adjustment: -1 }], gross: -1, fees: 7.5, taxes: 0.6, irrf: 0, net: -9.1 },
    { date: "2026-12-17", market: "BMF", trades: [{ side: "V", contract: "WIN G27", quantity: 1, price: 168010, adjustment: 67 }], gross: 67, fees: 7.5, taxes: 0.6, irrf: 0.59, net: 58.9 }
];

test("sem dados, mostra o aviso de importação e esconde os painéis", () => {
    const el = iniciar({});
    assert.equal(el("sem-daytrade").hidden, false);
    assert.equal(el("painel-mensal").hidden, true);
    assert.equal(el("painel-pregoes").hidden, true);
});

test("mostra o resumo mensal e os pregões mais recentes primeiro", () => {
    const el = iniciar({ [CHAVE]: JSON.stringify(dias) });
    assert.equal(el("sem-daytrade").hidden, true);
    assert.equal(el("painel-mensal").hidden, false);
    const [mes] = el("lista-mensal").children;
    const textos = mes.textos().join(" | ").replace(/\u00a0/g, " ");
    assert.match(textos, /^12\/2026 \| 2 \| R\$ 66,00 \| R\$ 16,20 \| R\$ 49,80/);
    assert.match(textos, /R\$ 9,96 \| R\$ 0,59/);
    const pregoes = el("lista-pregoes").children;
    assert.equal(pregoes.length, 2);
    assert.equal(pregoes[0].children[0].children[0].textContent, "17/12/2026");

    el("filtro-mes").value = "2026-11";
    el("filtro-mes").listeners.change();
    assert.equal(el("lista-pregoes").children.length, 0);
});

test("dados corrompidos mostram erro em vez de quebrar a página", () => {
    const el = iniciar({ [CHAVE]: "[{\"date\":\"x\"}]" });
    assert.equal(el("erro-daytrade").hidden, false);
    assert.equal(el("sem-daytrade").hidden, true);
});
