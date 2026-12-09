(function (root, factory) {
    const apuracao = factory();
    if (typeof module !== "undefined" && module.exports) module.exports = apuracao;
    else root.Apuracao = apuracao;
}(globalThis, function () {
    "use strict";

    function calcular({ trades, tipos, mes, vendasExternas, ajusteAcoes, ajusteEtf, ajusteFii, perdasComuns, perdasFii, irrf, impostoPendente }) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new Error("Informe um mês válido.");
        if (!Array.isArray(trades) || !trades.length) throw new Error("Importe as notas antes de calcular.");
        for (const valor of [vendasExternas, perdasComuns, perdasFii, irrf, impostoPendente]) {
            if (!Number.isFinite(valor) || valor < 0) throw new Error("Vendas, prejuízos, IRRF e imposto pendente devem ser valores não negativos.");
        }
        if (impostoPendente >= 10) throw new Error("O imposto anterior acumulado deve ser inferior a R$ 10.");
        if (![ajusteAcoes, ajusteEtf, ajusteFii].every(Number.isFinite)) {
            throw new Error("Informe valores válidos para os ajustes.");
        }
        const operacoes = trades.filter((item) => item.date.slice(0, 7) <= mes)
            .slice().sort((a, b) => a.date.localeCompare(b.date));
        if (!operacoes.length) throw new Error("Não há operações importadas até o mês selecionado.");
        const ladosPorDia = new Map();
        const posicoes = new Map();
        const resultados = { acao: ajusteAcoes, etf: ajusteEtf, fii: ajusteFii };
        let vendasAcoes = vendasExternas;
        let irrfNotas = 0;

        for (const item of operacoes) {
            if (!["VISTA", "FRACIONARIO"].includes(item.market)) {
                throw new Error("Há operações sem identificação de mercado ou fora do mercado à vista. Reimporte as notas e confira operações não abrangidas.");
            }
            const tipo = tipos[item.ticker];
            if (!["acao", "etf", "fii"].includes(tipo)) {
                throw new Error(`Classifique ${item.ticker} como ação, ETF de ações ou FII; outros tipos não são abrangidos.`);
            }
            const chave = `${item.date}:${item.ticker}`;
            const ladoAnterior = ladosPorDia.get(chave);
            if (ladoAnterior && ladoAnterior !== item.side) {
                throw new Error(`Possível day trade de ${item.ticker} em ${item.date.split("-").reverse().join("/")}. Esta apuração não contempla day trade.`);
            }
            ladosPorDia.set(chave, item.side);
            const posicao = posicoes.get(item.ticker) || { quantidade: 0, custo: 0 };
            if (item.side === "C") {
                posicao.quantidade += item.quantity;
                posicao.custo += item.value + item.fees;
            } else {
                if (item.quantity > posicao.quantidade) {
                    throw new Error(`Falta histórico de compras para ${item.ticker}.`);
                }
                const custo = posicao.custo * item.quantity / posicao.quantidade;
                if (item.date.slice(0, 7) === mes) {
                    resultados[tipo] += item.value - item.fees - custo;
                    irrfNotas += item.irrf || 0;
                    if (tipo === "acao") vendasAcoes += item.value;
                }
                posicao.quantidade -= item.quantity;
                posicao.custo = posicao.quantidade ? posicao.custo - custo : 0;
            }
            posicoes.set(item.ticker, posicao);
        }
        const ganhoIsento = vendasAcoes <= 20000 ? Math.max(resultados.acao, 0) : 0;
        const resultadoComum = resultados.acao - ganhoIsento + resultados.etf;
        const baseComum = Math.max(0, resultadoComum - perdasComuns);
        const baseFii = Math.max(0, resultados.fii - perdasFii);
        const arredondar = (valor) => Math.round((valor + Number.EPSILON) * 100) / 100;
        const impostoBruto = arredondar(baseComum * 0.15 + baseFii * 0.20);
        irrfNotas = arredondar(irrfNotas);
        const irrfUsado = Math.min(arredondar(irrf + irrfNotas), impostoBruto);
        const impostoMes = arredondar(impostoBruto - irrfUsado);
        const total = arredondar(impostoMes + impostoPendente);
        return {
            vendasAcoes, resultados, ganhoIsento, baseComum, baseFii, impostoBruto, irrfNotas, irrfUsado, impostoMes, total,
            perdasComunsRestantes: Math.max(0, perdasComuns - resultadoComum),
            perdasFiiRestantes: Math.max(0, perdasFii - resultados.fii)
        };
    }

    return { calcular };
}));
