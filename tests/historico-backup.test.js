"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CHAVES = {
    carteira: "calculadora-covered-call-carteira-v1",
    historico: "calculadora-covered-call-historico-v1",
    tipos: "calculadora-covered-call-tipos-fiscais-v1"
};

function iniciar(armazenado, { confirmar = true } = {}) {
    class Elemento {
        constructor() {
            this.children = [];
            this.listeners = {};
            this.value = "";
            this.textContent = "";
            this.hidden = false;
            this.files = [];
            this.classes = new Set();
            this.classList = { add: (c) => this.classes.add(c), remove: (c) => this.classes.delete(c) };
        }
        addEventListener(tipo, callback) { this.listeners[tipo] = callback; }
        replaceChildren(...filhos) { this.children = filhos; }
        appendChild(filho) { this.children.push(filho); }
        append(...filhos) { this.children.push(...filhos); }
        add(filho) { this.children.push(filho); }
        setAttribute() {}
        click() { this.clicado = true; }
        querySelectorAll() { return []; }
        get options() { return this.children; }
    }
    const elementos = new Map();
    const criados = [];
    const dados = new Map(Object.entries(armazenado));
    const document = {
        getElementById(id) {
            if (!elementos.has(id)) elementos.set(id, new Elemento());
            return elementos.get(id);
        },
        createElement() { const elemento = new Elemento(); criados.push(elemento); return elemento; },
        createElementNS() { return new Elemento(); }
    };
    const blobs = [];
    const window = {
        location: { protocol: "file:" },
        localStorage: {
            getItem: (chave) => (dados.has(chave) ? dados.get(chave) : null),
            setItem: (chave, valor) => dados.set(chave, String(valor)),
            removeItem: (chave) => dados.delete(chave)
        },
        confirm: () => confirmar,
        addEventListener() {}
    };
    const contexto = {
        document, window, Option: class { constructor(t, v) { this.textContent = t; this.value = v; } },
        Blob: class { constructor(partes) { this.texto = partes.join(""); blobs.push(this); } },
        URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
        setTimeout: (fn) => fn(),
        Eventos: require("../web/eventos.js"),
        DayTrade: require("../web/daytrade.js")
    };
    const codigo = fs.readFileSync(path.join(__dirname, "..", "web", "historico.js"), "utf8");
    vm.runInNewContext(codigo, contexto);
    return { el: (id) => document.getElementById(id), dados, blobs, criados };
}

const historico = [{ date: "2025-01-05", ticker: "TEST3", side: "C", quantity: 20, price: 10, value: 200, fees: 1 }];
const carteira = [{ ativo: "TEST3", precoMedio: 10.05, quantidade: 20 }];

test("exporta carteira, histórico e classificações em um arquivo JSON", () => {
    const { el, blobs, criados } = iniciar({
        [CHAVES.carteira]: JSON.stringify(carteira),
        [CHAVES.historico]: JSON.stringify(historico),
        [CHAVES.tipos]: JSON.stringify({ TEST3: "acao" })
    });
    el("exportar-backup").listeners.click();
    const backup = JSON.parse(blobs[0].texto);
    assert.equal(backup.formato, "bolsa-backup");
    assert.deepEqual(backup.carteira, carteira);
    assert.deepEqual(backup.historico, historico);
    assert.deepEqual(backup.tipos, { TEST3: "acao" });
    assert.ok(criados.some((elemento) => elemento.clicado && elemento.download.startsWith("bolsa-backup-")));
});

async function restaurar(armazenado, conteudo, opcoes) {
    const ctx = iniciar(armazenado, opcoes);
    ctx.el("arquivo-backup").files = [{ text: async () => conteudo }];
    await ctx.el("arquivo-backup").listeners.change();
    return ctx;
}

test("restaura um backup válido substituindo os dados e remove o que não existia nele", async () => {
    const backup = { formato: "bolsa-backup", versao: 1, exportadoEm: "2026-12-01T10:00:00Z", carteira, historico, tipos: null };
    const { el, dados } = await restaurar({ [CHAVES.tipos]: JSON.stringify({ OUTR3: "fii" }) }, JSON.stringify(backup));
    assert.deepEqual(JSON.parse(dados.get(CHAVES.carteira)), carteira);
    assert.deepEqual(JSON.parse(dados.get(CHAVES.historico)), historico);
    assert.equal(dados.has(CHAVES.tipos), false);
    assert.match(el("status-backup").textContent, /restaurado: 1 operação/);
    assert.equal(el("lista-historico").children.length, 1);
});

test("recusa arquivos inválidos ou cancelados sem alterar os dados", async () => {
    const original = { [CHAVES.historico]: JSON.stringify(historico) };
    const invalidos = [
        "não é json",
        JSON.stringify({ formato: "outro", versao: 1 }),
        JSON.stringify({ formato: "bolsa-backup", versao: 1, carteira: null, tipos: null, historico: [{ ticker: "x" }] })
    ];
    for (const conteudo of invalidos) {
        const { el, dados } = await restaurar(original, conteudo);
        assert.equal(dados.get(CHAVES.historico), original[CHAVES.historico]);
        assert.ok(el("status-backup").classes.has("error"), conteudo);
    }
    const valido = JSON.stringify({ formato: "bolsa-backup", versao: 1, carteira: null, historico: [], tipos: null });
    const { dados } = await restaurar(original, valido, { confirmar: false });
    assert.equal(dados.get(CHAVES.historico), original[CHAVES.historico]);
});

test("backup inclui e restaura eventos societários e aceita backups antigos sem eles", async () => {
    const chaveEventos = "calculadora-covered-call-eventos-v1";
    const eventos = [{ tipo: "conversao", data: "2025-02-01", origem: "TEST3", destino: "NOVA3", fator: 1, dinheiroPorUnidade: 0 }];
    const { el, blobs } = iniciar({
        [CHAVES.historico]: JSON.stringify(historico),
        [chaveEventos]: JSON.stringify(eventos)
    });
    el("exportar-backup").listeners.click();
    assert.deepEqual(JSON.parse(blobs[0].texto).eventos, eventos);

    const comEventos = { formato: "bolsa-backup", versao: 1, carteira, historico, tipos: null, eventos };
    const restaurado = await restaurar({}, JSON.stringify(comEventos));
    assert.deepEqual(JSON.parse(restaurado.dados.get(chaveEventos)), eventos);

    const antigo = { formato: "bolsa-backup", versao: 1, carteira, historico, tipos: null };
    const semEventos = await restaurar({ [chaveEventos]: JSON.stringify(eventos) }, JSON.stringify(antigo));
    assert.equal(semEventos.dados.has(chaveEventos), false);

    const invalido = await restaurar({}, JSON.stringify({ ...comEventos, eventos: [{ tipo: "x" }] }));
    assert.ok(invalido.el("status-backup").classes.has("error"));
});

test("backup inclui e restaura day trades e aceita backups antigos sem eles", async () => {
    const chave = "calculadora-covered-call-daytrade-v1";
    const dayTrades = [{
        date: "2026-12-17", market: "BMF",
        trades: [{ side: "C", contract: "WIN G27", quantity: 1, price: 167565, adjustment: 67 }],
        gross: 67, fees: 7.5, taxes: 0.6, irrf: 0.59, net: 58.9
    }];
    const { el, blobs } = iniciar({ [chave]: JSON.stringify(dayTrades) });
    el("exportar-backup").listeners.click();
    assert.deepEqual(JSON.parse(blobs[0].texto).daytrade, dayTrades);

    const comDayTrade = { formato: "bolsa-backup", versao: 1, carteira, historico, tipos: null, daytrade: dayTrades };
    const restaurado = await restaurar({}, JSON.stringify(comDayTrade));
    assert.deepEqual(JSON.parse(restaurado.dados.get(chave)), dayTrades);

    const antigo = { formato: "bolsa-backup", versao: 1, carteira, historico, tipos: null };
    const semDayTrade = await restaurar({ [chave]: JSON.stringify(dayTrades) }, JSON.stringify(antigo));
    assert.equal(semDayTrade.dados.has(chave), false);

    const invalido = await restaurar({}, JSON.stringify({ ...comDayTrade, daytrade: [{ date: "x" }] }));
    assert.ok(invalido.el("status-backup").classes.has("error"));
});
