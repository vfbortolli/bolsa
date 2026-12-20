"use strict";

(function () {
    const STORAGE_KEY = "calculadora-covered-call-carteira-v1";
    const HISTORY_KEY = "calculadora-covered-call-historico-v1";
    const TYPES_KEY = "calculadora-covered-call-tipos-fiscais-v1";
    const EVENTS_KEY = "calculadora-covered-call-eventos-v1";
    const DAYTRADE_KEY = DayTrade.CHAVE;
    const form = document.getElementById("form-notas");
    const arquivosNotas = document.getElementById("arquivos-notas");
    const botao = document.getElementById("calcular-notas");
    const status = document.getElementById("status-notas");
    const lista = document.getElementById("lista-historico");
    const vazio = document.getElementById("historico-vazio");
    const erro = document.getElementById("erro-historico");
    const filtroAtivo = document.getElementById("filtro-ativo");
    const filtroOperacao = document.getElementById("filtro-operacao");
    const painelGrafico = document.getElementById("painel-grafico-historico");
    const descricaoGrafico = document.getElementById("grafico-historico-descricao");
    const vazioGrafico = document.getElementById("grafico-historico-vazio");
    const areaGrafico = document.getElementById("area-grafico-historico");
    const grafico = document.getElementById("grafico-historico");
    const tiposFiscais = document.getElementById("tipos-fiscais");
    const statusClassificacao = document.getElementById("status-classificacao");
    const formApuracao = document.getElementById("form-apuracao");
    const erroApuracao = document.getElementById("erro-apuracao");
    const resultadoApuracao = document.getElementById("resultado-apuracao");
    let historico = [];
    let dayTrades = [];
    let eventos = [];
    let erroEventos = "";
    let tiposManuais = new Map();
    let catalogo = new Map();
    let consultaCatalogo;
    let erroTipos = "";

    function validarTipos(dados) {
        if (!dados || Array.isArray(dados) || typeof dados !== "object"
            || !Object.entries(dados).every(([ticker, tipo]) =>
                /^[A-Z0-9]{4,12}$/.test(ticker) && ["acao", "fii", "etf", "outro"].includes(tipo)
            )) throw new TypeError("As classificações salvas são inválidas.");
        return dados;
    }

    function validarCarteira(carteira) {
        if (!Array.isArray(carteira) || !carteira.every((item) =>
            item && typeof item.ativo === "string" && item.ativo.trim() && item.ativo.length <= 20
            && Number.isFinite(item.precoMedio) && item.precoMedio > 0
            && (item.quantidade === undefined || (Number.isFinite(item.quantidade) && item.quantidade > 0))
        )) throw new TypeError("A carteira do backup é inválida.");
        return carteira;
    }

    function carregarTiposManuais() {
        try {
            const salvo = window.localStorage.getItem(TYPES_KEY);
            tiposManuais = new Map(Object.entries(validarTipos(salvo === null ? {} : JSON.parse(salvo))));
            erroTipos = "";
        } catch (falha) {
            erroTipos = `Não foi possível carregar as classificações salvas: ${falha.message}`;
            statusClassificacao.textContent = erroTipos;
        }
    }

    async function consultarCatalogo() {
        if (!historico.length || consultaCatalogo) return;
        if (window.location.protocol === "file:") {
            statusClassificacao.textContent = `${erroTipos} Abra pelo servidor Flask para classificar automaticamente; você também pode selecionar os tipos manualmente.`.trim();
            return;
        }
        statusClassificacao.textContent = `${erroTipos} Consultando catálogo público de ativos...`.trim();
        consultaCatalogo = fetch("/api/carteira/tipos", { cache: "no-store" });
        try {
            const resposta = await consultaCatalogo;
            const dados = await resposta.json();
            if (!resposta.ok) throw new Error(dados.error || "Não foi possível consultar o catálogo.");
            if (!Array.isArray(dados.assets) || !dados.assets.every((item) =>
                item && typeof item.symbol === "string" && /^[A-Z0-9]{4,12}$/.test(item.symbol)
                && ["acao", "fii", "etf", "outro"].includes(item.type)
            )) throw new Error("O catálogo de ativos é inválido.");
            catalogo = new Map(dados.assets.map((item) => [item.symbol, item.type]));
            atualizarTiposFiscais();
            statusClassificacao.textContent = `${erroTipos} Tipos sugeridos pelo catálogo atual da brapi. Confirme ETFs, ativos não encontrados e demais classificações antes de calcular.`.trim();
        } catch (falha) {
            statusClassificacao.textContent = `${erroTipos} Não foi possível consultar o catálogo: ${falha.message} Classifique os ativos manualmente.`.trim();
        } finally {
            consultaCatalogo = null;
        }
    }

    function validarHistorico(operacoes) {
        if (!Array.isArray(operacoes) || !operacoes.every((item) =>
            item && typeof item.ticker === "string" && /^[A-Z0-9]{4,12}$/.test(item.ticker)
            && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
            && Number.isFinite(Date.parse(`${item.date}T00:00:00Z`))
            && new Date(`${item.date}T00:00:00Z`).toISOString().slice(0, 10) === item.date
            && (item.side === "C" || item.side === "V")
            && Number.isInteger(item.quantity) && item.quantity > 0
            && Number.isFinite(item.price) && item.price > 0
            && Number.isFinite(item.value) && item.value > 0
            && Number.isFinite(item.fees) && item.fees >= 0
            && (item.irrf === undefined || (Number.isFinite(item.irrf) && item.irrf >= 0))
        )) throw new TypeError("O formato do histórico de operações é inválido.");
        return operacoes;
    }

    function formatarMoeda(valor, casas = 2) {
        return valor.toLocaleString("pt-BR", {
            style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: casas
        });
    }

    function criarElementoSvg(nome, atributos = {}, texto) {
        const elemento = document.createElementNS("http://www.w3.org/2000/svg", nome);
        Object.entries(atributos).forEach(([chave, valor]) => elemento.setAttribute(chave, String(valor)));
        if (texto !== undefined) elemento.textContent = texto;
        return elemento;
    }

    function renderizarGrafico(operacoes) {
        const ticker = filtroAtivo.value;
        painelGrafico.hidden = !ticker;
        grafico.replaceChildren();
        areaGrafico.hidden = !ticker || operacoes.length === 0;
        vazioGrafico.hidden = !ticker || operacoes.length > 0;
        if (!ticker) return;

        descricaoGrafico.textContent = `Preços unitários negociados de ${ticker}; a linha conecta as operações em ordem cronológica.`;
        if (!operacoes.length) return;

        const largura = 800;
        const altura = 320;
        const margem = { topo: 22, direita: 24, inferior: 48, esquerda: 84 };
        const esquerda = margem.esquerda;
        const direita = largura - margem.direita;
        const topo = margem.topo;
        const inferior = altura - margem.inferior;
        const larguraPlot = direita - esquerda;
        const alturaPlot = inferior - topo;
        const ordenadas = operacoes.map((item, indice) => ({ ...item, indice }))
            .sort((a, b) => a.date.localeCompare(b.date) || a.indice - b.indice);
        const datas = ordenadas.map((item) => Date.parse(`${item.date}T00:00:00Z`));
        const menorData = datas[0];
        const maiorData = datas[datas.length - 1];
        const precos = ordenadas.map((item) => item.price);
        const menorPreco = Math.min(...precos);
        const maiorPreco = Math.max(...precos);
        const folgaPreco = Math.max((maiorPreco - menorPreco) * 0.12, maiorPreco * 0.04, 0.01);
        const minimoY = Math.max(0, menorPreco - folgaPreco);
        const maximoY = maiorPreco + folgaPreco;
        const posicaoX = (data) => menorData === maiorData
            ? esquerda + larguraPlot / 2
            : esquerda + (data - menorData) / (maiorData - menorData) * larguraPlot;
        const posicaoY = (preco) => inferior - (preco - minimoY) / (maximoY - minimoY) * alturaPlot;
        const pontos = ordenadas.map((item, indice) => ({
            ...item,
            x: posicaoX(datas[indice]),
            y: posicaoY(item.price)
        }));

        if (menorData === maiorData && pontos.length > 1) {
            const espacamento = Math.min(8, 44 / (pontos.length - 1));
            pontos.forEach((ponto, indice) => {
                ponto.x += (indice - (pontos.length - 1) / 2) * espacamento;
            });
        }

        for (let indice = 0; indice <= 4; indice += 1) {
            const preco = minimoY + (maximoY - minimoY) * indice / 4;
            const y = posicaoY(preco);
            grafico.appendChild(criarElementoSvg("line", {
                x1: esquerda, x2: direita, y1: y, y2: y, class: "history-chart-grid"
            }));
            grafico.appendChild(criarElementoSvg("text", {
                x: esquerda - 12, y: y + 4, class: "history-chart-label", "text-anchor": "end"
            }, formatarMoeda(preco)));
        }

        const datasUnicas = [...new Set(ordenadas.map((item) => item.date))];
        const indicesDatas = datasUnicas.length > 2
            ? [0, Math.floor((datasUnicas.length - 1) / 2), datasUnicas.length - 1]
            : datasUnicas.map((_, indice) => indice);
        indicesDatas.forEach((indice) => {
            const data = datasUnicas[indice];
            const x = posicaoX(Date.parse(`${data}T00:00:00Z`));
            grafico.appendChild(criarElementoSvg("line", {
                x1: x, x2: x, y1: topo, y2: inferior, class: "history-chart-grid vertical"
            }));
            grafico.appendChild(criarElementoSvg("text", {
                x, y: inferior + 24, class: "history-chart-label", "text-anchor": "middle"
            }, data.split("-").reverse().slice(0, 2).join("/")));
        });

        grafico.appendChild(criarElementoSvg("path", {
            d: pontos.map((ponto, indice) => `${indice ? "L" : "M"} ${ponto.x} ${ponto.y}`).join(" "),
            class: "history-chart-line"
        }));
        pontos.forEach((ponto) => {
            const data = ponto.date.split("-").reverse().join("/");
            const lado = ponto.side === "C" ? "Compra" : "Venda";
            const detalhe = `${data} · ${lado} · ${formatarMoeda(ponto.price, 4)} · ${ponto.quantity.toLocaleString("pt-BR")} unidades`;
            const marcador = ponto.side === "C"
                ? criarElementoSvg("circle", {
                    cx: ponto.x, cy: ponto.y, r: 6, class: "history-chart-point buy"
                })
                : criarElementoSvg("rect", {
                    x: ponto.x - 5, y: ponto.y - 5, width: 10, height: 10, class: "history-chart-point sell"
                });
            marcador.appendChild(criarElementoSvg("title", {}, detalhe));
            grafico.appendChild(marcador);
        });
    }

    function atualizarFiltro() {
        const selecionado = filtroAtivo.value;
        filtroAtivo.replaceChildren(new Option("Todos", ""));
        [...new Set(historico.map((item) => item.ticker))].sort().forEach((ticker) => {
            filtroAtivo.add(new Option(ticker, ticker));
        });
        if ([...filtroAtivo.options].some((opcao) => opcao.value === selecionado)) {
            filtroAtivo.value = selecionado;
        }
    }

    function atualizarTiposFiscais() {
        tiposFiscais.replaceChildren();
        const titulo = document.createElement("h3");
        titulo.textContent = "Tipos dos ativos";
        tiposFiscais.appendChild(titulo);
        const campos = document.createElement("div");
        campos.className = "tax-fields";
        [...new Set([
            ...historico.map((item) => item.ticker),
            ...eventos.flatMap((evento) => [evento.origem, evento.destino])
        ])].sort().forEach((ticker) => {
            const grupo = document.createElement("div");
            const label = document.createElement("label");
            const select = document.createElement("select");
            select.id = `tipo-fiscal-${ticker}`;
            select.name = ticker;
            select.required = true;
            label.htmlFor = select.id;
            label.textContent = ticker;
            select.add(new Option("Selecione", ""));
            select.add(new Option("Ação", "acao"));
            select.add(new Option("ETF de ações", "etf"));
            select.add(new Option("FII", "fii"));
            select.add(new Option("Outro / não abrangido", "outro"));
            const tipoCatalogo = catalogo.get(ticker);
            select.value = tiposManuais.get(ticker) || (tipoCatalogo === "etf" ? "" : tipoCatalogo || "");
            const origem = document.createElement("p");
            origem.className = "tax-type-origin";
            origem.textContent = tiposManuais.has(ticker) ? "Classificação salva neste navegador."
                : tipoCatalogo === "etf" ? "ETF encontrado: confirme se é ETF de ações."
                : tipoCatalogo ? "Sugestão do catálogo atual da brapi; confira."
                : "Tipo não identificado; selecione manualmente.";
            select.addEventListener("change", () => {
                if (select.value) tiposManuais.set(ticker, select.value);
                else tiposManuais.delete(ticker);
                try {
                    window.localStorage.setItem(TYPES_KEY, JSON.stringify(Object.fromEntries(tiposManuais)));
                    erroTipos = "";
                    origem.textContent = select.value ? "Classificação salva neste navegador." : "Tipo não selecionado.";
                } catch (falha) {
                    erroTipos = `Não foi possível salvar as classificações: ${falha.message}`;
                    statusClassificacao.textContent = erroTipos;
                    origem.textContent = "Alteração não salva; confira novamente ao recarregar.";
                }
            });
            grupo.append(label, select, origem);
            campos.appendChild(grupo);
        });
        tiposFiscais.appendChild(campos);
        resultadoApuracao.hidden = true;
    }

    formApuracao.addEventListener("input", () => {
        resultadoApuracao.hidden = true;
        erroApuracao.hidden = true;
    });

    formApuracao.addEventListener("submit", (event) => {
        event.preventDefault();
        erroApuracao.hidden = true;
        resultadoApuracao.hidden = true;
        try {
            const tipos = Object.fromEntries([...tiposFiscais.querySelectorAll("select")].map((select) => [select.name, select.value]));
            const resultado = Apuracao.calcular({
                trades: historico, eventos, tipos, dayTrades, mes: document.getElementById("mes-apuracao").value
            });
            const itens = [
                ["Vendas de ações", resultado.vendasAcoes],
                ["Resultado de ações", resultado.resultados.acao],
                ["Resultado de ETFs de ações", resultado.resultados.etf],
                ["Resultado de FIIs", resultado.resultados.fii],
                ["Ganho isento em ações", resultado.ganhoIsento],
                ["Prejuízo comum de meses anteriores", resultado.perdasComunsAnteriores],
                ["Prejuízo de FII de meses anteriores", resultado.perdasFiiAnteriores],
                ["Base tributável de operações comuns", resultado.baseComum],
                ["Base tributável de FIIs", resultado.baseFii],
                ["Resultado líquido de day trade (futuros)", resultado.resultadoDayTrade],
                ["Prejuízo de day trade de meses anteriores", resultado.perdasDayTradeAnteriores],
                ["Base tributável de day trade", resultado.baseDayTrade],
                ["Imposto antes do IRRF", resultado.impostoBruto],
                ["IRRF retido nas notas do mês", resultado.irrfNotas],
                ["IRRF de day trade do mês", resultado.irrfDayTrade],
                ["IRRF não utilizado de meses anteriores do ano", resultado.irrfAnterior],
                ["IRRF utilizado", resultado.irrfUsado],
                ["Imposto estimado do mês", resultado.impostoMes],
                ["Imposto inferior a R$ 10 de meses anteriores", resultado.impostoAnterior],
                ["Total", resultado.total],
                ["Prejuízo comum a compensar", resultado.perdasComunsRestantes],
                ["Prejuízo de FII a compensar", resultado.perdasFiiRestantes],
                ["Prejuízo de day trade a compensar", resultado.perdasDayTradeRestantes],
                ["IRRF a compensar no ano", resultado.irrfRestante]
            ];
            const preencher = (lista, pares) => {
                lista.replaceChildren();
                pares.forEach(([nome, valor]) => {
                    const grupo = document.createElement("div");
                    const termo = document.createElement("dt");
                    const detalhe = document.createElement("dd");
                    termo.textContent = nome;
                    detalhe.textContent = valor;
                    grupo.append(termo, detalhe);
                    lista.appendChild(grupo);
                });
            };
            const resumo = document.getElementById("resumo-apuracao");
            preencher(resumo, itens.map(([nome, valor]) => [nome, formatarMoeda(valor)]));
            const situacao = document.createElement("p");
            situacao.className = "tax-situation";
            situacao.textContent = resultado.darf
                ? "Estimativa: há valor para recolher (DARF 6015)."
                : resultado.total > 0
                    ? `Estimativa inferior a R$ 10: ${formatarMoeda(resultado.impostoAcumulado)} será somado ao próximo mês com imposto.`
                    : "Estimativa: sem imposto a recolher nas operações abrangidas.";
            resumo.appendChild(situacao);
            const blocoDarf = document.getElementById("darf-apuracao");
            const dataBr = (data) => data.split("-").reverse().join("/");
            if (resultado.darf) {
                preencher(document.getElementById("dados-darf"), [
                    ["Código da receita", resultado.darf.codigo],
                    ["Período de apuração", dataBr(resultado.darf.periodoApuracao)],
                    ["Vencimento", dataBr(resultado.darf.vencimento)],
                    ["Valor do principal", formatarMoeda(resultado.darf.valor)]
                ]);
            }
            blocoDarf.hidden = !resultado.darf;
            resultadoApuracao.hidden = false;
        } catch (falha) {
            erroApuracao.textContent = falha.message;
            erroApuracao.hidden = false;
        }
    });

    const formEvento = document.getElementById("form-evento");
    const tipoEvento = document.getElementById("evento-tipo");
    const statusEventos = document.getElementById("status-eventos");
    const listaEventos = document.getElementById("lista-eventos");
    const eventosVazio = document.getElementById("eventos-vazio");

    function informarEventos(texto, falhou = false) {
        statusEventos.textContent = texto;
        if (falhou) statusEventos.classList.add("error");
        else statusEventos.classList.remove("error");
    }

    function carregarEventos() {
        try {
            const salvo = window.localStorage.getItem(EVENTS_KEY);
            eventos = salvo === null ? [] : Eventos.validarEventos(JSON.parse(salvo));
            erroEventos = "";
        } catch (falha) {
            eventos = [];
            erroEventos = `Não foi possível carregar os eventos societários: ${falha.message}`;
        }
    }

    // Salva eventos e a carteira recalculada a partir das notas; desfaz se algo falhar.
    function salvarEventos(novos) {
        if (!historico.length) throw new Error("Importe as notas antes de alterar eventos.");
        const carteira = Eventos.carteira(historico, novos);
        const anteriores = [EVENTS_KEY, STORAGE_KEY].map((chave) => [chave, window.localStorage.getItem(chave)]);
        try {
            window.localStorage.setItem(EVENTS_KEY, JSON.stringify(novos));
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(carteira));
        } catch (falha) {
            anteriores.forEach(([chave, valor]) => {
                try {
                    if (valor === null) window.localStorage.removeItem(chave);
                    else window.localStorage.setItem(chave, valor);
                } catch (_) { /* mantém a mensagem da falha original */ }
            });
            throw falha;
        }
        eventos = novos;
        return carteira;
    }

    function renderizarEventos() {
        listaEventos.replaceChildren();
        eventosVazio.hidden = eventos.length > 0;
        if (erroEventos) informarEventos(erroEventos, true);
        if (!eventos.length) return;
        let efeitos = new Map();
        try {
            efeitos = Eventos.percorrer({ trades: historico, eventos }).efeitos;
        } catch (falha) {
            informarEventos(`Os eventos não se aplicam ao histórico atual: ${falha.message}`, true);
        }
        const formatarQuantidade = (valor) => valor.toLocaleString("pt-BR", { maximumFractionDigits: 8 });
        const dataBr = (data) => data.split("-").reverse().join("/");
        eventos.forEach((evento) => {
            const efeito = efeitos.get(evento);
            const linha = document.createElement("tr");
            const extra = !efeito ? "—"
                : evento.tipo === "conversao" ? formatarMoeda(efeito.dinheiro)
                : `${formatarQuantidade(efeito.fracao)} ${evento.destino}` + (evento.leilao
                    ? ` (leilão ${dataBr(evento.leilao.data)}: ${formatarMoeda(evento.leilao.valor)})`
                    : efeito.fracao ? " (leilão não informado)" : "");
            [
                dataBr(evento.data),
                evento.tipo === "conversao" ? "Conversão" : "Liquidação em cotas",
                `${evento.origem} → ${evento.destino} (× ${formatarQuantidade(evento.fator)})`,
                efeito ? `${formatarQuantidade(efeito.quantidadeOrigem)} ${evento.origem}` : "—",
                efeito ? `${formatarQuantidade(efeito.quantidadeRecebida)} ${evento.destino}` : "—",
                extra,
                efeito ? formatarMoeda(efeito.custoTransferido) : "—"
            ].forEach((valor) => {
                const celula = document.createElement("td");
                celula.textContent = valor;
                linha.appendChild(celula);
            });
            const acoes = document.createElement("td");
            const remover = document.createElement("button");
            remover.type = "button";
            remover.textContent = "Excluir";
            remover.addEventListener("click", () => {
                if (!window.confirm(`Excluir o evento ${evento.origem} → ${evento.destino}? A carteira será recalculada a partir das notas e dos eventos restantes, substituindo edições manuais.`)) return;
                try {
                    const carteira = salvarEventos(eventos.filter((item) => item !== evento));
                    erroEventos = "";
                    informarEventos(`Evento excluído. Carteira recalculada com ${carteira.length} posição(ões).`);
                    renderizarEventos();
                    atualizarTiposFiscais();
                } catch (falha) {
                    informarEventos(`Não foi possível excluir o evento: ${falha.message}`, true);
                }
            });
            acoes.appendChild(remover);
            linha.appendChild(acoes);
            listaEventos.appendChild(linha);
        });
    }

    function alternarCamposEvento() {
        document.querySelectorAll("[data-evento]").forEach((campo) => {
            campo.hidden = campo.dataset.evento !== tipoEvento.value;
        });
    }

    tipoEvento.addEventListener("change", alternarCamposEvento);

    formEvento.addEventListener("submit", (event) => {
        event.preventDefault();
        try {
            if (!historico.length) throw new Error("Importe as notas antes de registrar eventos.");
            const texto = (id) => document.getElementById(id).value.trim();
            const numero = (id) => document.getElementById(id).valueAsNumber;
            const evento = {
                tipo: tipoEvento.value,
                data: texto("evento-data"),
                origem: texto("evento-origem").toUpperCase(),
                destino: texto("evento-destino").toUpperCase(),
                fator: numero("evento-fator")
            };
            if (evento.tipo === "conversao") {
                evento.dinheiroPorUnidade = numero("evento-dinheiro");
            } else {
                evento.custoUnitario = numero("evento-custo");
                const dataLeilao = texto("evento-leilao-data");
                const valorLeilao = numero("evento-leilao-valor");
                if (dataLeilao || Number.isFinite(valorLeilao)) {
                    if (!dataLeilao || !Number.isFinite(valorLeilao)) throw new Error("Informe data e valor do leilão, ou deixe os dois em branco.");
                    evento.leilao = { data: dataLeilao, valor: valorLeilao };
                } else {
                    evento.leilao = null;
                }
            }
            const novos = Eventos.validarEventos([...eventos, evento]);
            Eventos.carteira(historico, novos);
            if (!window.confirm(`Registrar ${evento.origem} → ${evento.destino}? A carteira será recalculada a partir das notas e dos eventos, substituindo edições manuais.`)) {
                informarEventos("Registro cancelado; nada foi alterado.");
                return;
            }
            const carteira = salvarEventos(novos);
            erroEventos = "";
            formEvento.reset();
            alternarCamposEvento();
            informarEventos(`Evento registrado. Carteira recalculada com ${carteira.length} posição(ões); confira a quantidade recebida com o seu extrato.`);
            renderizarEventos();
            atualizarTiposFiscais();
        } catch (falha) {
            informarEventos(`Não foi possível registrar o evento: ${falha.message}`, true);
        }
    });

    function renderizar() {
        const exibidas = historico.filter((item) =>
            (!filtroAtivo.value || item.ticker === filtroAtivo.value)
            && (!filtroOperacao.value || item.side === filtroOperacao.value)
        ).slice().reverse();
        lista.replaceChildren();
        exibidas.forEach((item) => {
            const linha = document.createElement("tr");
            [
                item.date.split("-").reverse().join("/"),
                item.ticker,
                item.side === "C" ? "Compra" : "Venda",
                item.quantity.toLocaleString("pt-BR"),
                formatarMoeda(item.price, 4),
                formatarMoeda(item.value),
                formatarMoeda(item.fees, 4)
            ].forEach((valor) => {
                const celula = document.createElement("td");
                celula.textContent = valor;
                linha.appendChild(celula);
            });
            lista.appendChild(linha);
        });
        vazio.hidden = exibidas.length > 0;
        vazio.textContent = historico.length
            ? "Nenhuma operação corresponde aos filtros."
            : "Ainda não há histórico. Importe suas notas XP para visualizar as operações.";
        renderizarGrafico(exibidas);
    }

    function carregarHistorico() {
        try {
            const salvo = window.localStorage.getItem(HISTORY_KEY);
            historico = salvo === null ? [] : validarHistorico(JSON.parse(salvo));
            const salvoDayTrade = window.localStorage.getItem(DAYTRADE_KEY);
            dayTrades = salvoDayTrade === null ? [] : DayTrade.validar(JSON.parse(salvoDayTrade));
            erro.hidden = true;
            atualizarFiltro();
            atualizarTiposFiscais();
            renderizar();
            renderizarEventos();
            consultarCatalogo();
        } catch (falha) {
            erro.textContent = `Não foi possível carregar o histórico: ${falha.message}`;
            erro.hidden = false;
        }
    }

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const arquivos = Array.from(arquivosNotas.files);
        if (!arquivos.length) {
            status.textContent = "Selecione a pasta que contém os PDFs.";
            status.classList.add("error");
            return;
        }
        if (window.location.protocol === "file:") {
            status.textContent = "Abra esta tela pelo servidor Flask para processar as notas.";
            status.classList.add("error");
            return;
        }
        const dados = new FormData();
        arquivos.forEach((arquivo) => dados.append("notas", arquivo, arquivo.name));
        botao.disabled = true;
        status.classList.remove("error");
        status.textContent = `Processando ${arquivos.length} arquivo(s)...`;
        try {
            const resposta = await fetch("/api/carteira/notas", { method: "POST", body: dados });
            const resultado = await resposta.json();
            if (!resposta.ok) throw new Error(resultado.error || "Não foi possível processar as notas.");
            const operacoes = validarHistorico(resultado.trades);
            const novosDayTrades = DayTrade.validar(resultado.dayTrades || []);
            if (
                (!operacoes.length && !novosDayTrades.length)
                || !Number.isInteger(resultado.notesCount) || resultado.notesCount <= 0
                || !Number.isFinite(resultado.purchaseFees) || resultado.purchaseFees < 0
            ) {
                throw new Error("A resposta do processamento das notas é inválida.");
            }
            let posicoes;
            try {
                posicoes = Eventos.carteira(operacoes, eventos);
            } catch (falha) {
                throw new Error(eventos.length
                    ? `Os eventos societários registrados não se aplicam a estas notas: ${falha.message} Exclua ou corrija o evento antes de importar.`
                    : falha.message);
            }
            if (!window.confirm(
                `Foram calculadas ${posicoes.length} posições e ${operacoes.length} operações em ${resultado.notesCount} nota(s)` +
                (novosDayTrades.length ? `, além de ${novosDayTrades.length} pregão(ões) de day trade em futuros` : "") + ". " +
                "Isso vai substituir a carteira, o histórico e os day trades salvos neste navegador. Deseja continuar?"
            )) {
                status.textContent = "Importação cancelada; a carteira e o histórico foram mantidos.";
                return;
            }
            const anteriores = [HISTORY_KEY, DAYTRADE_KEY, STORAGE_KEY].map((chave) => [chave, window.localStorage.getItem(chave)]);
            try {
                window.localStorage.setItem(HISTORY_KEY, JSON.stringify(operacoes));
                window.localStorage.setItem(DAYTRADE_KEY, JSON.stringify(novosDayTrades));
                window.localStorage.setItem(STORAGE_KEY, JSON.stringify(posicoes));
            } catch (falha) {
                try {
                    anteriores.forEach(([chave, valor]) => {
                        if (valor === null) window.localStorage.removeItem(chave);
                        else window.localStorage.setItem(chave, valor);
                    });
                } catch (restauracao) {
                    throw new Error(`Não foi possível salvar as notas nem restaurar os dados anteriores: ${falha.message}; ${restauracao.message}`);
                }
                throw falha;
            }
            historico = operacoes;
            dayTrades = novosDayTrades;
            erro.hidden = true;
            atualizarFiltro();
            atualizarTiposFiscais();
            renderizar();
            renderizarEventos();
            consultarCatalogo();
            status.textContent = `${resultado.notesCount} nota(s), ${operacoes.length} operação(ões) e ${posicoes.length} posição(ões) importadas. Custos das compras rateados: ${formatarMoeda(resultado.purchaseFees)}.`
                + (dayTrades.length ? ` Day trade: ${dayTrades.length} pregão(ões) em futuros, na aba Day trade.` : "");
        } catch (falha) {
            status.textContent = `Não foi possível importar as notas: ${falha.message}`;
            status.classList.add("error");
        } finally {
            botao.disabled = false;
        }
    });

    const BACKUP_FORMATO = "bolsa-backup";
    const BACKUP_CHAVES = { carteira: STORAGE_KEY, historico: HISTORY_KEY, tipos: TYPES_KEY, eventos: EVENTS_KEY, daytrade: DAYTRADE_KEY };
    const statusBackup = document.getElementById("status-backup");
    const arquivoBackup = document.getElementById("arquivo-backup");

    function informarBackup(texto, falhou = false) {
        statusBackup.textContent = texto;
        if (falhou) statusBackup.classList.add("error");
        else statusBackup.classList.remove("error");
    }

    document.getElementById("exportar-backup").addEventListener("click", () => {
        try {
            const backup = { formato: BACKUP_FORMATO, versao: 1, exportadoEm: new Date().toISOString() };
            Object.entries(BACKUP_CHAVES).forEach(([nome, chave]) => {
                const salvo = window.localStorage.getItem(chave);
                backup[nome] = salvo === null ? null : JSON.parse(salvo);
            });
            if (Object.keys(BACKUP_CHAVES).every((nome) => !backup[nome])) {
                informarBackup("Não há dados salvos neste navegador para exportar.", true);
                return;
            }
            const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = `bolsa-backup-${backup.exportadoEm.slice(0, 10)}.json`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 0);
            informarBackup("Backup exportado. Guarde o arquivo em local seguro: ele contém sua carteira e suas operações.");
        } catch (falha) {
            informarBackup(`Não foi possível exportar o backup: ${falha.message}`, true);
        }
    });

    arquivoBackup.addEventListener("change", async () => {
        const arquivo = arquivoBackup.files[0];
        if (!arquivo) return;
        try {
            const backup = JSON.parse(await arquivo.text());
            if (!backup || backup.formato !== BACKUP_FORMATO || backup.versao !== 1) {
                throw new TypeError("O arquivo não é um backup desta aplicação.");
            }
            if (backup.carteira !== null) validarCarteira(backup.carteira);
            if (backup.historico !== null) validarHistorico(backup.historico);
            if (backup.tipos !== null) validarTipos(backup.tipos);
            // Backups anteriores aos eventos societários não têm essa chave.
            if (backup.eventos === undefined) backup.eventos = null;
            if (backup.eventos !== null) Eventos.validarEventos(backup.eventos);
            // Backups anteriores ao day trade também não têm essa chave.
            if (backup.daytrade === undefined) backup.daytrade = null;
            if (backup.daytrade !== null) DayTrade.validar(backup.daytrade);
            const data = Number.isFinite(Date.parse(backup.exportadoEm))
                ? new Date(backup.exportadoEm).toLocaleString("pt-BR") : "data desconhecida";
            if (!window.confirm(
                `Restaurar o backup de ${data}? Isso substitui a carteira, o histórico, os day trades, as classificações e os eventos societários salvos neste navegador.`
            )) {
                informarBackup("Restauração cancelada; os dados atuais foram mantidos.");
                return;
            }
            const anteriores = Object.fromEntries(Object.values(BACKUP_CHAVES).map((chave) => [chave, window.localStorage.getItem(chave)]));
            try {
                Object.entries(BACKUP_CHAVES).forEach(([nome, chave]) => {
                    if (backup[nome] === null) window.localStorage.removeItem(chave);
                    else window.localStorage.setItem(chave, JSON.stringify(backup[nome]));
                });
            } catch (falha) {
                Object.entries(anteriores).forEach(([chave, valor]) => {
                    try {
                        if (valor === null) window.localStorage.removeItem(chave);
                        else window.localStorage.setItem(chave, valor);
                    } catch (_) { /* mantém a mensagem da falha original */ }
                });
                throw falha;
            }
            carregarTiposManuais();
            carregarEventos();
            carregarHistorico();
            informarBackup(`Backup restaurado: ${backup.historico ? backup.historico.length : 0} operação(ões) e ${backup.carteira ? backup.carteira.length : 0} posição(ões).`);
        } catch (falha) {
            informarBackup(`Não foi possível restaurar o backup: ${falha.message}`, true);
        } finally {
            arquivoBackup.value = "";
        }
    });

    filtroAtivo.addEventListener("change", renderizar);
    filtroOperacao.addEventListener("change", renderizar);
    window.addEventListener("storage", (event) => {
        if (event.key === HISTORY_KEY || event.key === DAYTRADE_KEY) carregarHistorico();
        if (event.key === EVENTS_KEY) {
            carregarEventos();
            renderizarEventos();
            atualizarTiposFiscais();
        }
        if (event.key === TYPES_KEY) {
            carregarTiposManuais();
            atualizarTiposFiscais();
        }
    });
    carregarTiposManuais();
    carregarEventos();
    carregarHistorico();
}());
