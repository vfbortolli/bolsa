(function (root, factory) {
    const eventos = typeof module !== "undefined" && module.exports ? require("./eventos.js") : root.Eventos;
    const apuracao = factory(eventos);
    if (typeof module !== "undefined" && module.exports) module.exports = apuracao;
    else root.Apuracao = apuracao;
}(globalThis, function (Eventos) {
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

    // Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher), em UTC.
    function pascoa(ano) {
        const a = ano % 19;
        const b = Math.floor(ano / 100);
        const c = ano % 100;
        const d = Math.floor(b / 4);
        const e = b % 4;
        const f = Math.floor((b + 8) / 25);
        const g = Math.floor((b - f + 1) / 3);
        const h = (19 * a + b - d - g + 15) % 30;
        const i = Math.floor(c / 4);
        const k = c % 4;
        const l = (32 + 2 * e + 2 * i - h - k) % 7;
        const m = Math.floor((a + 11 * h + 22 * l) / 451);
        const mesPascoa = Math.floor((h + l - 7 * m + 114) / 31);
        const dia = ((h + l - 7 * m + 114) % 31) + 1;
        return new Date(Date.UTC(ano, mesPascoa - 1, dia));
    }

    // Dias sem expediente bancário nacional: feriados nacionais, Carnaval,
    // Sexta-feira Santa, Corpus Christi e 31/12 (sem atendimento ao público).
    function feriadosBancarios(ano) {
        const fixos = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "12-25", "12-31"]
            .map((dia) => `${ano}-${dia}`);
        if (ano >= 2024) fixos.push(`${ano}-11-20`);
        const base = pascoa(ano).getTime();
        const moveis = [-48, -47, -2, 60]
            .map((dias) => formatarData(new Date(base + dias * 86400000)));
        return new Set([...fixos, ...moveis]);
    }

    // Último dia útil do mês seguinte, considerando fins de semana e feriados bancários nacionais.
    function vencimento(mes) {
        const [ano, numero] = mes.split("-").map(Number);
        const data = new Date(Date.UTC(ano, numero + 1, 0));
        const feriados = feriadosBancarios(data.getUTCFullYear());
        while ([0, 6].includes(data.getUTCDay()) || feriados.has(formatarData(data))) {
            data.setUTCDate(data.getUTCDate() - 1);
        }
        return formatarData(data);
    }

    // Percorre notas e eventos societários e soma, por mês, o resultado das vendas por tipo.
    function resultadosMensais(trades, eventos, tipos, mes) {
        const ladosPorDia = new Map();
        const tipoDe = (ticker) => {
            const tipo = tipos[ticker];
            if (!["acao", "etf", "fii"].includes(tipo)) {
                throw new Error(`Classifique ${ticker} como ação, ETF de ações ou FII; outros tipos não são abrangidos.`);
            }
            return tipo;
        };
        const { vendas } = Eventos.percorrer({
            trades, eventos, ate: mes,
            aoOperar(item) {
                if (!["VISTA", "FRACIONARIO"].includes(item.market)) {
                    throw new Error("Há operações sem identificação de mercado ou fora do mercado à vista. Reimporte as notas e confira operações não abrangidas.");
                }
                tipoDe(item.ticker);
                const chave = `${item.date}:${item.ticker}`;
                const ladoAnterior = ladosPorDia.get(chave);
                if (ladoAnterior && ladoAnterior !== item.side) {
                    throw new Error(`Possível day trade de ${item.ticker} em ${item.date.split("-").reverse().join("/")}. A apuração contempla apenas day trade de futuros (parte BM&F das notas), não de ações.`);
                }
                ladosPorDia.set(chave, item.side);
            }
        });
        const meses = new Map();
        for (const venda of vendas) {
            const tipo = tipoDe(venda.ticker);
            const mesVenda = venda.data.slice(0, 7);
            const dados = meses.get(mesVenda) || { resultados: { acao: 0, etf: 0, fii: 0 }, vendasAcoes: 0, irrfNotas: 0 };
            dados.resultados[tipo] += venda.resultado;
            dados.irrfNotas += venda.irrf;
            if (tipo === "acao") dados.vendasAcoes += venda.valor;
            meses.set(mesVenda, dados);
        }
        return meses;
    }

    // Soma, por mês, o resultado líquido e o IRRF dos day trades de futuros.
    function dayTradesMensais(dayTrades, mes) {
        const meses = new Map();
        dayTrades.filter((dia) => dia.date.slice(0, 7) <= mes).forEach((dia) => {
            const mesDia = dia.date.slice(0, 7);
            const dados = meses.get(mesDia) || { resultado: 0, irrf: 0 };
            dados.resultado += dia.net;
            dados.irrf += dia.irrf;
            meses.set(mesDia, dados);
        });
        return meses;
    }

    // Apura o mês informado encadeando, desde a primeira venda, prejuízos,
    // IRRF não utilizado (dentro do ano-calendário) e imposto inferior a R$ 10.
    // Day trade (20%) e operações comuns usam o mesmo DARF 6015: o IRRF e o
    // imposto inferior a R$ 10 são somados, mas prejuízos de day trade só
    // compensam ganhos de day trade.
    function calcular({ trades, eventos = [], tipos, mes, dayTrades = [] }) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new Error("Informe um mês válido.");
        if (!Array.isArray(trades) || !Array.isArray(dayTrades) || (!trades.length && !dayTrades.length)) {
            throw new Error("Importe as notas antes de calcular.");
        }
        if (![...trades, ...dayTrades].some((item) => item.date.slice(0, 7) <= mes)) {
            throw new Error("Não há operações importadas até o mês selecionado.");
        }
        const meses = resultadosMensais(trades, eventos, tipos, mes);
        const mesesDayTrade = dayTradesMensais(dayTrades, mes);
        const ordem = [...new Set([...meses.keys(), ...mesesDayTrade.keys(), mes])].sort();

        let perdasComuns = 0;
        let perdasFii = 0;
        let perdasDayTrade = 0;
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

            const dayTrade = mesesDayTrade.get(atual) || { resultado: 0, irrf: 0 };
            const resultadoDayTrade = arredondar(dayTrade.resultado);
            const perdasDayTradeAnteriores = perdasDayTrade;
            const baseDayTrade = arredondar(Math.max(0, resultadoDayTrade - perdasDayTrade));
            perdasDayTrade = arredondar(Math.max(0, perdasDayTrade - resultadoDayTrade));

            const impostoBruto = arredondar(baseComum * 0.15 + baseFii * 0.20 + baseDayTrade * 0.20);
            const irrfNotas = arredondar(dados.irrfNotas);
            const irrfDayTrade = arredondar(dayTrade.irrf);
            const irrfAnterior = irrfSaldo;
            const irrfDisponivel = arredondar(irrfAnterior + irrfNotas + irrfDayTrade);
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
                resultadoDayTrade, perdasDayTradeAnteriores, baseDayTrade, perdasDayTradeRestantes: perdasDayTrade,
                impostoBruto, irrfNotas, irrfDayTrade, irrfAnterior, irrfUsado, irrfRestante: irrfSaldo,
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
