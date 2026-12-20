(function (root, factory) {
    const modulo = factory();
    if (typeof module !== "undefined" && module.exports) module.exports = modulo;
    else root.DayTrade = modulo;
}(globalThis, function () {
    "use strict";

    const CHAVE = "calculadora-covered-call-daytrade-v1";
    const ALIQUOTA = 0.20;

    const arredondar = (valor) => Math.round((valor + Number.EPSILON) * 100) / 100;
    const numero = (valor) => Number.isFinite(valor);
    const naoNegativo = (valor) => numero(valor) && valor >= 0;

    function dataValida(data) {
        return typeof data === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data)
            && Number.isFinite(Date.parse(`${data}T00:00:00Z`))
            && new Date(`${data}T00:00:00Z`).toISOString().slice(0, 10) === data;
    }

    // Pregões de day trade em futuros, como o servidor extrai da parte BM&F das notas.
    function validar(dias) {
        if (!Array.isArray(dias) || !dias.every((dia) =>
            dia && dataValida(dia.date) && dia.market === "BMF"
            && Array.isArray(dia.trades) && dia.trades.length > 0
            && dia.trades.every((item) =>
                item && (item.side === "C" || item.side === "V")
                && typeof item.contract === "string" && /^[A-Z0-9]{2,8} [A-Z0-9]{2,8}$/.test(item.contract)
                && Number.isInteger(item.quantity) && item.quantity > 0
                && numero(item.price) && item.price > 0
                && numero(item.adjustment))
            && numero(dia.gross) && naoNegativo(dia.fees) && naoNegativo(dia.taxes) && naoNegativo(dia.irrf)
            && numero(dia.net) && Math.abs(dia.gross - dia.fees - dia.taxes - dia.net) < 0.015
        )) throw new TypeError("O formato dos day trades é inválido.");
        return dias;
    }

    // Resumo por mês, em ordem cronológica, com o prejuízo de day trade
    // transportado entre meses (só compensa ganhos de day trade).
    function resumoMensal(dias) {
        const meses = new Map();
        dias.forEach((dia) => {
            const mes = dia.date.slice(0, 7);
            const dados = meses.get(mes) || { mes, pregoes: 0, operacoes: 0, bruto: 0, custos: 0, impostos: 0, liquido: 0, irrf: 0 };
            dados.pregoes += 1;
            dados.operacoes += dia.trades.length;
            dados.bruto += dia.gross;
            dados.custos += dia.fees;
            dados.impostos += dia.taxes;
            dados.liquido += dia.net;
            dados.irrf += dia.irrf;
            meses.set(mes, dados);
        });
        let perdas = 0;
        return [...meses.values()].sort((a, b) => a.mes.localeCompare(b.mes)).map((dados) => {
            const liquido = arredondar(dados.liquido);
            const perdasAnteriores = perdas;
            const base = arredondar(Math.max(0, liquido - perdas));
            perdas = arredondar(Math.max(0, perdas - liquido));
            const imposto = arredondar(base * ALIQUOTA);
            const irrf = arredondar(dados.irrf);
            return {
                mes: dados.mes,
                pregoes: dados.pregoes,
                operacoes: dados.operacoes,
                bruto: arredondar(dados.bruto),
                custos: arredondar(dados.custos),
                impostos: arredondar(dados.impostos),
                liquido,
                perdasAnteriores,
                base,
                imposto,
                irrf,
                impostoAposIrrf: arredondar(Math.max(0, imposto - irrf)),
                perdasRestantes: perdas
            };
        });
    }

    return { CHAVE, validar, resumoMensal };
}));
