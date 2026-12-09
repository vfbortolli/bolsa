"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calcularOperacao, simularPrecoMedio } = require("../web/calculos.js");

test("calcula contratos cobertos, sobra e cenários com alíquota configurável", () => {
    const resultado = calcularOperacao({
        quantidade: 580,
        precoMedio: 17.93,
        premioCall: 0.43,
        precoRecompraCall: 0.2,
        strike: 16.4,
        custos: 10,
        aliquotaIr: 15
    });

    assert.equal(resultado.contratos, 5);
    assert.equal(resultado.acoesCobertas, 500);
    assert.equal(resultado.acoesSobra, 80);
    assert.equal(resultado.premioBruto, 215);
    assert.equal(resultado.lucroAcoes, -765);
    assert.equal(resultado.irPo, 30.75);
    assert.equal(resultado.lucroLiquidoPo, 174.25);
    assert.equal(resultado.irExercida, 0);
    assert.equal(resultado.lucroLiquidoExercida, -560);
    assert.equal(resultado.custoRecompraCall, 100);
    assert.equal(resultado.acoesMantidas, 580);
    assert.equal(resultado.irRecompra, 15.75);
    assert.equal(resultado.lucroLiquidoRecompra, 89.25);
});

test("não aplica IR estimado quando o cenário tem prejuízo", () => {
    const resultado = calcularOperacao({
        quantidade: 100,
        precoMedio: 20,
        premioCall: 0.1,
        precoRecompraCall: 0.6,
        strike: 10,
        custos: 0,
        aliquotaIr: 15
    });

    assert.equal(resultado.irPo, 1.5);
    assert.equal(resultado.irExercida, 0);
    assert.equal(resultado.lucroLiquidoExercida, -990);
    assert.equal(resultado.irRecompra, 0);
    assert.equal(resultado.lucroLiquidoRecompra, -50);
});

test("rejeita quantidade insuficiente e parâmetros inválidos", () => {
    const base = {
        quantidade: 100,
        precoMedio: 10,
        premioCall: 1,
        precoRecompraCall: 0.5,
        strike: 11,
        custos: 0,
        aliquotaIr: 15
    };

    assert.throws(() => calcularOperacao({ ...base, quantidade: 99 }), /pelo menos 100/);
    assert.throws(() => calcularOperacao({ ...base, quantidade: 100.5 }), /quantidade inteira/);
    assert.throws(() => calcularOperacao({ ...base, precoRecompraCall: -0.01 }), /preço de recompra/);
    assert.throws(() => calcularOperacao({ ...base, aliquotaIr: 101 }), /entre 0% e 100%/);
    assert.throws(() => calcularOperacao({ ...base, custos: -1 }), /custos iguais ou maiores/);
});

test("simula compra com PM ponderado e custos", () => {
    const resultado = simularPrecoMedio({
        quantidadeAtual: 100,
        precoMedioAtual: 10,
        tipoOperacao: "compra",
        quantidadeOperacao: 50,
        precoOperacao: 13,
        custosCompra: 1.5
    });

    assert.equal(resultado.quantidadeFinal, 150);
    assert.equal(resultado.precoMedioFinal, 11.01);
    assert.equal(resultado.valorOperacao, 650);
});

test("venda reduz a posição sem alterar o PM e rejeita venda acima do saldo", () => {
    const resultado = simularPrecoMedio({
        quantidadeAtual: 100,
        precoMedioAtual: 10,
        tipoOperacao: "venda",
        quantidadeOperacao: 40,
        precoOperacao: 8
    });

    assert.equal(resultado.quantidadeFinal, 60);
    assert.equal(resultado.precoMedioFinal, 10);
    assert.equal(resultado.valorOperacao, 320);
    assert.throws(() => simularPrecoMedio({
        quantidadeAtual: 100,
        precoMedioAtual: 10,
        tipoOperacao: "venda",
        quantidadeOperacao: 101,
        precoOperacao: 8
    }), /maior que a posição atual/);
});
