(function (root, factory) {
    const apuracao = factory();
    if (typeof module !== "undefined" && module.exports) module.exports = apuracao;
    else root.Apuracao = apuracao;
}(globalThis, function () {
    "use strict";

    const CODIGO_DARF = "6015";
    const LIMITE_ISENCAO_ACOES = 20000;
    const VALOR_MINIMO_DARF = 10;

    const arredondar = (valor) => Math.round((valor + Number.EPSILON) * 100) / 100;
    const formatarData = (data) => data.toISOString().slice(0, 10);

    // Último dia do mês de apuração.
    function periodoApuracao(mes) {
        const [ano, numero] = mes.split("-").map(Number);
        return formatarData(new Date(Date.UTC(ano, numero, 0)));
    }

    // Último dia útil do mês seguinte, considerando apenas fins de semana.
    function vencimento(mes) {
        const [ano, numero] = mes.split("-").map(Number);
        const data = new Date(Date.UTC(ano, numero + 1, 0));
        while ([0, 6].includes(data.getUTCDay())) data.setUTCDate(data.getUTCDate() - 1);
        return formatarData(data);
    }

    // Percorre o histórico e soma, por mês, o resultado das vendas por tipo.
    function resultadosMensais(trades, tipos, mes) {
        const operacoes = trades.filter((item) => item.date.slice(0, 7) <= mes)
            .slice().sort((a, b) => a.date.localeCompare(b.date));
        if (!operacoes.length) throw new Error("Não há operações importadas até o mês selecionado.");
        const ladosPorDia = new Map();
        const posicoes = new Map();
        const meses = new Map();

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
                const mesVenda = item.date.slice(0, 7);
                const dados = meses.get(mesVenda) || { resultados: { acao: 0, etf: 0, fii: 0 }, vendasAcoes: 0, irrfNotas: 0 };
                dados.resultados[tipo] += item.value - item.fees - custo;
                dados.irrfNotas += item.irrf || 0;
                if (tipo === "acao") dados.vendasAcoes += item.value;
                meses.set(mesVenda, dados);
                posicao.quantidade -= item.quantity;
                posicao.custo = posicao.quantidade ? posicao.custo - custo : 0;
            }
            posicoes.set(item.ticker, posicao);
        }
        return meses;
    }

    // Apura o mês informado encadeando, desde a primeira venda, prejuízos,
    // IRRF não utilizado (dentro do ano-calendário) e imposto inferior a R$ 10.
    function calcular({ trades, tipos, mes }) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new Error("Informe um mês válido.");
        if (!Array.isArray(trades) || !trades.length) throw new Error("Importe as notas antes de calcular.");
        const meses = resultadosMensais(trades, tipos, mes);
        const ordem = [...new Set([...meses.keys(), mes])].sort();

        let perdasComuns = 0;
        let perdasFii = 0;
        let irrfSaldo = 0;
        let impostoPendente = 0;
        let anoAnterior = null;
        let resultado = null;

        for (const atual of ordem) {
            const ano = atual.slice(0, 4);
            // O IRRF que sobra em dezembro vai para a declaração anual, não para janeiro.
            if (anoAnterior !== null && ano !== anoAnterior) irrfSaldo = 0;
            anoAnterior = ano;

            const dados = meses.get(atual) || { resultados: { acao: 0, etf: 0, fii: 0 }, vendasAcoes: 0, irrfNotas: 0 };
            const resultados = {
                acao: arredondar(dados.resultados.acao),
                etf: arredondar(dados.resultados.etf),
                fii: arredondar(dados.resultados.fii)
            };
            const vendasAcoes = arredondar(dados.vendasAcoes);
            const ganhoIsento = vendasAcoes <= LIMITE_ISENCAO_ACOES ? Math.max(resultados.acao, 0) : 0;
            const resultadoComum = arredondar(resultados.acao - ganhoIsento + resultados.etf);
            const perdasComunsAnteriores = perdasComuns;
            const perdasFiiAnteriores = perdasFii;
            const baseComum = arredondar(Math.max(0, resultadoComum - perdasComuns));
            const baseFii = arredondar(Math.max(0, resultados.fii - perdasFii));
            perdasComuns = arredondar(Math.max(0, perdasComuns - resultadoComum));
            perdasFii = arredondar(Math.max(0, perdasFii - resultados.fii));

            const impostoBruto = arredondar(baseComum * 0.15 + baseFii * 0.20);
            const irrfNotas = arredondar(dados.irrfNotas);
            const irrfAnterior = irrfSaldo;
            const irrfDisponivel = arredondar(irrfAnterior + irrfNotas);
            const irrfUsado = Math.min(irrfDisponivel, impostoBruto);
            irrfSaldo = arredondar(irrfDisponivel - irrfUsado);
            const impostoMes = arredondar(impostoBruto - irrfUsado);
            const impostoAnterior = impostoPendente;
            const total = arredondar(impostoMes + impostoAnterior);
            const recolher = total >= VALOR_MINIMO_DARF;
            impostoPendente = recolher ? 0 : total;

            resultado = {
                vendasAcoes, resultados, ganhoIsento, baseComum, baseFii,
                perdasComunsAnteriores, perdasFiiAnteriores,
                perdasComunsRestantes: perdasComuns, perdasFiiRestantes: perdasFii,
                impostoBruto, irrfNotas, irrfAnterior, irrfUsado, irrfRestante: irrfSaldo,
                impostoMes, impostoAnterior, total,
                impostoAcumulado: impostoPendente,
                darf: recolher
                    ? { codigo: CODIGO_DARF, periodoApuracao: periodoApuracao(atual), vencimento: vencimento(atual), valor: total }
                    : null
            };
        }
        return resultado;
    }

    return { calcular, vencimento, periodoApuracao };
}));
