(function (root, factory) {
    const eventos = factory();
    if (typeof module !== "undefined" && module.exports) module.exports = eventos;
    else root.Eventos = eventos;
}(globalThis, function () {
    "use strict";

    // Eventos societários registrados manualmente.
    // - conversao: toda a posição de "origem" vira "fator" unidades de "destino" por unidade,
    //   herdando o custo total. O dinheiro pago por unidade é tratado como venda com custo zero.
    // - liquidacao: a posição de "origem" é encerrada sem efeito na apuração mensal (IR retido
    //   na fonte em definitivo). "destino" recebe a parte inteira de posição × fator ao custo
    //   unitário informado; a fração, quando leiloada, vira venda comum com esse mesmo custo.
    const TICKER = /^[A-Z0-9]{4,12}$/;
    const DATA = /^\d{4}-\d{2}-\d{2}$/;
    const casas = (valor, digitos) => Math.round((valor + Number.EPSILON) * 10 ** digitos) / 10 ** digitos;

    function dataValida(texto) {
        return typeof texto === "string" && DATA.test(texto)
            && Number.isFinite(Date.parse(`${texto}T00:00:00Z`))
            && new Date(`${texto}T00:00:00Z`).toISOString().slice(0, 10) === texto;
    }

    function validarEventos(lista) {
        if (!Array.isArray(lista)) throw new TypeError("Os eventos societários salvos são inválidos.");
        lista.forEach((evento, indice) => {
            const posicao = `Evento ${indice + 1}`;
            if (!evento || !["conversao", "liquidacao"].includes(evento.tipo)) throw new TypeError(`${posicao}: tipo inválido.`);
            if (!dataValida(evento.data)) throw new TypeError(`${posicao}: data inválida.`);
            if (!TICKER.test(evento.origem || "") || !TICKER.test(evento.destino || "")) {
                throw new TypeError(`${posicao}: informe os tickers de origem e destino.`);
            }
            if (evento.origem === evento.destino) throw new TypeError(`${posicao}: origem e destino devem ser diferentes.`);
            if (!Number.isFinite(evento.fator) || evento.fator <= 0) throw new TypeError(`${posicao}: a proporção deve ser maior que zero.`);
            if (evento.tipo === "conversao") {
                if (!Number.isFinite(evento.dinheiroPorUnidade) || evento.dinheiroPorUnidade < 0) {
                    throw new TypeError(`${posicao}: o dinheiro por unidade deve ser zero ou positivo.`);
                }
            } else {
                if (!Number.isFinite(evento.custoUnitario) || evento.custoUnitario <= 0) {
                    throw new TypeError(`${posicao}: o custo unitário das novas cotas deve ser maior que zero.`);
                }
                if (evento.leilao !== null && evento.leilao !== undefined) {
                    if (!dataValida(evento.leilao.data) || evento.leilao.data < evento.data) {
                        throw new TypeError(`${posicao}: a data do leilão deve ser igual ou posterior à do evento.`);
                    }
                    if (!Number.isFinite(evento.leilao.valor) || evento.leilao.valor <= 0) {
                        throw new TypeError(`${posicao}: o valor do leilão deve ser maior que zero.`);
                    }
                }
            }
        });
        return lista;
    }

    // Percorre notas e eventos em ordem. No mesmo dia, as notas vêm antes dos eventos
    // e os eventos antes dos leilões. Devolve as posições finais, as vendas realizadas
    // (inclusive dinheiro de conversão e leilão de frações) e o efeito de cada evento.
    function percorrer({ trades, eventos = [], ate, aoOperar }) {
        const itens = [];
        trades.forEach((item, indice) => itens.push({ data: item.date, ordem: 0, indice, trade: item }));
        eventos.forEach((evento, indice) => {
            itens.push({ data: evento.data, ordem: 1, indice, evento });
            if (evento.tipo === "liquidacao" && evento.leilao) {
                itens.push({ data: evento.leilao.data, ordem: 2, indice, leilao: evento });
            }
        });
        const filtrados = itens.filter((item) => !ate || item.data.slice(0, 7) <= ate)
            .sort((a, b) => a.data.localeCompare(b.data) || a.ordem - b.ordem || a.indice - b.indice);

        const posicoes = new Map();
        const vendas = [];
        const efeitos = new Map();
        const tocados = new Set();
        const obter = (ticker) => posicoes.get(ticker) || { quantidade: 0, custo: 0 };
        const dataBr = (data) => data.split("-").reverse().join("/");

        for (const item of filtrados) {
            if (item.trade) {
                const operacao = item.trade;
                if (aoOperar) aoOperar(operacao);
                const posicao = obter(operacao.ticker);
                if (operacao.side === "C") {
                    posicao.quantidade += operacao.quantity;
                    posicao.custo += operacao.value + operacao.fees;
                } else {
                    if (operacao.quantity > posicao.quantidade) {
                        throw new Error(`Falta histórico de compras para ${operacao.ticker}: a venda de ${dataBr(operacao.date)} é maior que a posição nas notas fornecidas.`);
                    }
                    const custo = posicao.custo * operacao.quantity / posicao.quantidade;
                    vendas.push({
                        data: operacao.date, ticker: operacao.ticker, valor: operacao.value,
                        resultado: operacao.value - operacao.fees - custo, irrf: operacao.irrf || 0
                    });
                    posicao.quantidade -= operacao.quantity;
                    posicao.custo = posicao.quantidade ? posicao.custo - custo : 0;
                }
                posicoes.set(operacao.ticker, posicao);
            } else if (item.evento) {
                const evento = item.evento;
                const origem = obter(evento.origem);
                if (!origem.quantidade) {
                    throw new Error(`Não há posição de ${evento.origem} em ${dataBr(evento.data)} para o evento ${evento.origem} → ${evento.destino}.`);
                }
                const bruto = casas(origem.quantidade * evento.fator, 8);
                const recebida = Math.floor(bruto);
                const fracao = casas(bruto - recebida, 8);
                const destino = obter(evento.destino);
                const efeito = { quantidadeOrigem: origem.quantidade, quantidadeRecebida: recebida, fracao, dinheiro: 0, custoTransferido: 0 };
                if (evento.tipo === "conversao") {
                    if (fracao) {
                        throw new Error(`A conversão de ${evento.origem} gera fração de ${evento.destino}; registre a proporção que resulta em quantidade inteira.`);
                    }
                    efeito.dinheiro = casas(origem.quantidade * evento.dinheiroPorUnidade, 2);
                    efeito.custoTransferido = origem.custo;
                    destino.quantidade += recebida;
                    destino.custo += origem.custo;
                    if (efeito.dinheiro > 0) {
                        vendas.push({ data: evento.data, ticker: evento.origem, valor: efeito.dinheiro, resultado: efeito.dinheiro, irrf: 0 });
                    }
                } else {
                    efeito.custoTransferido = casas(recebida * evento.custoUnitario, 2);
                    destino.quantidade += recebida;
                    destino.custo += efeito.custoTransferido;
                }
                posicoes.set(evento.origem, { quantidade: 0, custo: 0 });
                posicoes.set(evento.destino, destino);
                tocados.add(evento.destino);
                efeitos.set(evento, efeito);
            } else {
                const evento = item.leilao;
                const efeito = efeitos.get(evento);
                if (!efeito || !efeito.fracao) {
                    throw new Error(`O evento ${evento.origem} → ${evento.destino} não gera fração para leilão.`);
                }
                vendas.push({
                    data: evento.leilao.data, ticker: evento.destino, valor: evento.leilao.valor,
                    resultado: evento.leilao.valor - efeito.fracao * evento.custoUnitario, irrf: 0
                });
            }
        }
        return { posicoes, vendas, efeitos, tocados };
    }

    // Carteira calculada a partir das notas e dos eventos, no formato salvo pela aplicação.
    function carteira(trades, eventos) {
        const { posicoes, tocados } = percorrer({ trades, eventos });
        return [...posicoes.entries()]
            .filter(([, posicao]) => posicao.quantidade > 0)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([ativo, posicao]) => ({
                ativo,
                precoMedio: posicao.custo / posicao.quantidade,
                quantidade: posicao.quantidade,
                origemPm: tocados.has(ativo) ? "notas XP e eventos" : "notas XP"
            }));
    }

    return { validarEventos, percorrer, carteira };
}));
