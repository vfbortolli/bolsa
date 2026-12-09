(function (root, factory) {
    const calculadora = factory();

    if (typeof module !== "undefined" && module.exports) {
        module.exports = calculadora;
    } else {
        root.Calculos = calculadora;
    }
}(globalThis, function () {
    "use strict";

    function calcularOperacao({ quantidade, precoMedio, premioCall, precoRecompraCall, strike, custos, aliquotaIr = 15 }) {
        if (!Number.isInteger(quantidade) || quantidade < 100) {
            throw new RangeError("Informe pelo menos 100 ações, em uma quantidade inteira.");
        }
        if (!Number.isFinite(precoMedio) || precoMedio <= 0) {
            throw new RangeError("Informe um preço médio maior que zero.");
        }
        if (!Number.isFinite(premioCall) || premioCall < 0) {
            throw new RangeError("Informe um prêmio igual ou maior que zero.");
        }
        if (!Number.isFinite(precoRecompraCall) || precoRecompraCall < 0) {
            throw new RangeError("Informe um preço de recompra igual ou maior que zero.");
        }
        if (!Number.isFinite(strike) || strike <= 0) {
            throw new RangeError("Informe um strike maior que zero.");
        }
        if (!Number.isFinite(custos) || custos < 0) {
            throw new RangeError("Informe custos iguais ou maiores que zero.");
        }
        if (!Number.isFinite(aliquotaIr) || aliquotaIr < 0 || aliquotaIr > 100) {
            throw new RangeError("A alíquota estimada deve estar entre 0% e 100%.");
        }

        const contratos = Math.floor(quantidade / 100);
        const acoesCobertas = contratos * 100;
        const acoesSobra = quantidade % 100;
        const arredondarMoeda = (valor) => Math.round((valor + Number.EPSILON) * 100) / 100;
        const premioBruto = arredondarMoeda(premioCall * acoesCobertas);
        const custoRecompraCall = arredondarMoeda(precoRecompraCall * acoesCobertas);
        const lucroBrutoPo = arredondarMoeda(premioBruto - custos);
        const lucroAcoes = arredondarMoeda((strike - precoMedio) * acoesCobertas);
        const lucroBrutoExercida = arredondarMoeda(lucroAcoes + premioBruto - custos);
        const lucroBrutoRecompra = arredondarMoeda(premioBruto - custoRecompraCall - custos);
        const calcularIr = (lucroBruto) => arredondarMoeda(Math.max(lucroBruto, 0) * (aliquotaIr / 100));

        const irPo = calcularIr(lucroBrutoPo);
        const irExercida = calcularIr(lucroBrutoExercida);
        const irRecompra = calcularIr(lucroBrutoRecompra);

        return {
            contratos,
            acoesCobertas,
            acoesSobra,
            premioBruto,
            custoRecompraCall,
            custos,
            lucroAcoes,
            irPo,
            lucroLiquidoPo: arredondarMoeda(lucroBrutoPo - irPo),
            irExercida,
            lucroLiquidoExercida: arredondarMoeda(lucroBrutoExercida - irExercida),
            acoesMantidas: quantidade,
            irRecompra,
            lucroLiquidoRecompra: arredondarMoeda(lucroBrutoRecompra - irRecompra)
        };
    }

    function simularPrecoMedio({
        quantidadeAtual,
        precoMedioAtual,
        tipoOperacao,
        quantidadeOperacao,
        precoOperacao,
        custosCompra = 0
    }) {
        if (!Number.isFinite(quantidadeAtual) || quantidadeAtual <= 0) {
            throw new RangeError("A quantidade atual deve ser maior que zero.");
        }
        if (!Number.isFinite(precoMedioAtual) || precoMedioAtual <= 0) {
            throw new RangeError("O preço médio atual deve ser maior que zero.");
        }
        if (tipoOperacao !== "compra" && tipoOperacao !== "venda") {
            throw new RangeError("Selecione compra ou venda.");
        }
        if (!Number.isFinite(quantidadeOperacao) || quantidadeOperacao <= 0) {
            throw new RangeError("A quantidade da operação deve ser maior que zero.");
        }
        if (!Number.isFinite(precoOperacao) || precoOperacao <= 0) {
            throw new RangeError("O preço por unidade deve ser maior que zero.");
        }
        if (!Number.isFinite(custosCompra) || custosCompra < 0) {
            throw new RangeError("Os custos da compra devem ser iguais ou maiores que zero.");
        }
        if (tipoOperacao === "venda" && quantidadeOperacao > quantidadeAtual) {
            throw new RangeError("A quantidade vendida não pode ser maior que a posição atual.");
        }

        const quantidadeFinal = tipoOperacao === "compra"
            ? quantidadeAtual + quantidadeOperacao
            : quantidadeAtual - quantidadeOperacao;
        const precoMedioFinal = tipoOperacao === "compra"
            ? (
                quantidadeAtual * precoMedioAtual
                + quantidadeOperacao * precoOperacao
                + custosCompra
            ) / quantidadeFinal
            : precoMedioAtual;

        return {
            quantidadeFinal,
            precoMedioFinal,
            valorOperacao: quantidadeOperacao * precoOperacao
        };
    }

    return { calcularOperacao, simularPrecoMedio };
}));
