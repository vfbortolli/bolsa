"use strict";

(function () {
    const STORAGE_KEY = "calculadora-covered-call-carteira-v1";
    const COTACOES_STORAGE_KEY = "calculadora-covered-call-cotacoes-v1";
    const posicoes = document.getElementById("lista-posicoes");
    const vazio = document.getElementById("estado-vazio");
    const semResultados = document.getElementById("sem-resultados");
    const filtroAtivo = document.getElementById("filtro-ativo");
    const filtroTipo = document.getElementById("filtro-tipo");
    const filtroResultado = document.getElementById("filtro-resultado");
    const totalPosicoes = document.getElementById("total-posicoes");
    const totalValorAtual = document.getElementById("total-valor-atual");
    const totalResultado = document.getElementById("total-resultado");
    const totalIncompleto = document.getElementById("total-incompleto");
    const erro = document.getElementById("erro-carteira");
    const botaoCotacoes = document.getElementById("consultar-cotacoes");
    const statusCotacoes = document.getElementById("status-cotacoes");
    const cotacoesDisponiveis = window.location.protocol !== "file:";
    const painelSimulacao = document.getElementById("painel-simulacao");
    const formSimulacao = document.getElementById("form-simulacao");
    const ativoSimulacao = document.getElementById("ativo-simulacao");
    const operacaoSimulacao = document.getElementById("operacao-simulacao");
    const quantidadeSimulacao = document.getElementById("quantidade-simulacao");
    const precoSimulacao = document.getElementById("preco-simulacao");
    const custosSimulacao = document.getElementById("custos-simulacao");
    const grupoCustosSimulacao = document.getElementById("custos-simulacao-group");
    const resultadoSimulacao = document.getElementById("resultado-simulacao");
    const erroSimulacao = document.getElementById("erro-simulacao");
    const semPosicoesSimulacao = document.getElementById("sem-posicoes-simulacao");
    let cotacoes = new Map();
    let consultandoCotacoes = false;

    function formatarMoeda(valor) {
        return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    }

    function formatarPrecoMedio(valor) {
        return valor.toLocaleString("pt-BR", {
            style: "currency",
            currency: "BRL",
            minimumFractionDigits: 2,
            maximumFractionDigits: 4
        });
    }

    function formatarHorarioCotacao(valor) {
        return new Intl.DateTimeFormat("pt-BR", {
            dateStyle: "short",
            timeStyle: "short",
            timeZone: "America/Sao_Paulo"
        }).format(new Date(valor));
    }

    function carregarCotacoes() {
        try {
            const dados = window.localStorage.getItem(COTACOES_STORAGE_KEY);
            if (dados === null) return new Map();

            const salvas = JSON.parse(dados);
            if (!Array.isArray(salvas)) {
                throw new TypeError("O formato das cotações salvas é inválido.");
            }

            const carregadas = new Map();
            salvas.forEach((cotacao) => {
                if (
                    !cotacao
                    || typeof cotacao.requestedSymbol !== "string"
                    || !/^[A-Z0-9]{4,12}$/.test(cotacao.requestedSymbol)
                    || typeof cotacao.symbol !== "string"
                    || !/^[A-Z0-9]{4,12}$/.test(cotacao.symbol)
                    || !Number.isFinite(cotacao.price)
                    || cotacao.price <= 0
                    || typeof cotacao.time !== "string"
                    || !Number.isFinite(Date.parse(cotacao.time))
                    || carregadas.has(cotacao.requestedSymbol)
                ) {
                    throw new TypeError("Há uma cotação salva inválida.");
                }
                carregadas.set(cotacao.requestedSymbol, cotacao);
            });
            return carregadas;
        } catch (erroCarregamento) {
            statusCotacoes.textContent =
                `Não foi possível carregar as cotações salvas: ${erroCarregamento.message}`;
            statusCotacoes.classList.add("error");
            return new Map();
        }
    }

    function tipoAtivo(ticker) {
        if (ticker.endsWith("11")) return "FII / ETF";
        if (ticker.endsWith("3") || ticker.endsWith("4") || ticker.endsWith("5") || ticker.endsWith("6")) {
            return "Ação";
        }
        return "Outro";
    }

    function carregarPosicoes() {
        try {
            const dados = window.localStorage.getItem(STORAGE_KEY);
            if (dados === null) return [];

            const carteira = JSON.parse(dados);
            if (!Array.isArray(carteira)) {
                throw new TypeError("O formato da carteira salva é inválido.");
            }

            return carteira.map((item) => {
                if (
                    !item
                    || typeof item.ativo !== "string"
                    || typeof item.precoMedio !== "number"
                    || !Number.isFinite(item.precoMedio)
                    || item.precoMedio <= 0
                ) {
                    throw new TypeError("Há um ativo com ticker ou preço médio inválido.");
                }
                const posicao = { ativo: item.ativo.trim().toUpperCase(), precoMedio: item.precoMedio };
                if (item.quantidade !== undefined) {
                    if (!Number.isFinite(item.quantidade) || item.quantidade <= 0) {
                        throw new TypeError(`A quantidade de ${posicao.ativo} é inválida.`);
                    }
                    posicao.quantidade = item.quantidade;
                }
                if (typeof item.origemPm === "string") posicao.origemPm = item.origemPm;
                return posicao;
            });
        } catch (errorCarregamento) {
            erro.textContent = `Não foi possível carregar a carteira: ${errorCarregamento.message}`;
            erro.hidden = false;
            return [];
        }
    }

    function renderizarPosicoes(carteira) {
        posicoes.replaceChildren();
        const busca = filtroAtivo.value.trim().toUpperCase();
        const exibidas = carteira.map((posicao) => {
            const cotacao = cotacoes.get(posicao.ativo);
            const valorAtual = cotacao && posicao.quantidade !== undefined
                ? cotacao.price * posicao.quantidade
                : undefined;
            const resultado = valorAtual === undefined
                ? undefined
                : valorAtual - (posicao.precoMedio * posicao.quantidade);
            return { ...posicao, cotacao, valorAtual, resultado };
        }).filter(({ ativo, resultado }) =>
            ativo.includes(busca)
            && (!filtroTipo.value || tipoAtivo(ativo) === filtroTipo.value)
            && (!filtroResultado.value
                || (filtroResultado.value === "positivo" && resultado !== undefined && resultado > 0)
                || (filtroResultado.value === "negativo" && resultado !== undefined && resultado < 0))
        );

        exibidas.forEach(({ ativo, precoMedio, quantidade, origemPm, cotacao, valorAtual, resultado }) => {
            const linha = document.createElement("tr");
            const valores = [
                ativo,
                tipoAtivo(ativo),
                quantidade === undefined ? "—" : quantidade.toLocaleString("pt-BR"),
                formatarMoeda(precoMedio),
                cotacao ? formatarMoeda(cotacao.price) : "—",
                valorAtual === undefined ? "—" : formatarMoeda(valorAtual),
                resultado === undefined ? "—" : formatarMoeda(resultado),
                cotacao ? formatarHorarioCotacao(cotacao.time) : "—",
                origemPm || "Carteira cadastrada"
            ];
            valores.forEach((valor, indice) => {
                const celula = document.createElement("td");
                if (indice === 0 && cotacao && Number.isFinite(cotacao.price) && cotacao.price > 0) {
                    const botao = document.createElement("button");
                    botao.type = "button";
                    botao.className = "simular-ativo";
                    botao.textContent = ativo;
                    botao.setAttribute("aria-label", `Simular compra ou venda de ${ativo}`);
                    botao.addEventListener("click", () => {
                        painelSimulacao.open = true;
                        resultadoSimulacao.hidden = true;
                        erroSimulacao.hidden = true;
                        if (quantidade === undefined) {
                            erroSimulacao.textContent =
                                `Informe a quantidade de ${ativo} na carteira para simular este ativo.`;
                            erroSimulacao.hidden = false;
                        } else {
                            ativoSimulacao.value = ativo;
                            precoSimulacao.value = String(cotacao.price);
                            quantidadeSimulacao.value = "";
                            custosSimulacao.value = "0";
                            quantidadeSimulacao.focus({ preventScroll: true });
                        }
                        painelSimulacao.scrollIntoView({ behavior: "smooth", block: "start" });
                    });
                    celula.appendChild(botao);
                } else {
                    celula.textContent = valor;
                }
                linha.appendChild(celula);
            });
            if (resultado !== undefined) {
                linha.cells[6].classList.add(resultado >= 0 ? "quote-positive" : "quote-negative");
            }
            posicoes.appendChild(linha);
        });

        vazio.hidden = carteira.length > 0;
        semResultados.hidden = carteira.length === 0 || exibidas.length > 0;
        totalPosicoes.hidden = exibidas.length === 0;
        const calculadas = exibidas.filter(({ resultado }) => resultado !== undefined);
        const somaValorAtual = calculadas.reduce((soma, { valorAtual }) => soma + valorAtual, 0);
        const somaResultado = calculadas.reduce((soma, { resultado }) => soma + resultado, 0);
        totalValorAtual.textContent = calculadas.length ? formatarMoeda(somaValorAtual) : "—";
        totalResultado.textContent = calculadas.length ? formatarMoeda(somaResultado) : "—";
        totalResultado.classList.remove("quote-positive", "quote-negative");
        if (calculadas.length) {
            totalResultado.classList.add(somaResultado >= 0 ? "quote-positive" : "quote-negative");
        }
        totalIncompleto.hidden = exibidas.length === 0 || calculadas.length === exibidas.length;
    }

    function renderizar() {
        erro.hidden = true;
        const carteira = carregarPosicoes().sort((a, b) => a.ativo.localeCompare(b.ativo));
        const tipos = carteira.map(({ ativo }) => tipoAtivo(ativo));
        document.getElementById("total-ativos").textContent = String(carteira.length);
        document.getElementById("total-acoes").textContent = String(tipos.filter((tipo) => tipo === "Ação").length);
        document.getElementById("total-fundos").textContent = String(tipos.filter((tipo) => tipo === "FII / ETF").length);
        renderizarPosicoes(carteira);
        botaoCotacoes.disabled = carteira.length === 0 || consultandoCotacoes || !cotacoesDisponiveis;
        renderizarAtivosSimulacao(carteira);
    }

    function atualizarFiltro() {
        renderizarPosicoes(carregarPosicoes().sort((a, b) => a.ativo.localeCompare(b.ativo)));
    }

    filtroAtivo.addEventListener("input", atualizarFiltro);
    [filtroTipo, filtroResultado].forEach((filtro) => {
        filtro.addEventListener("change", atualizarFiltro);
    });

    botaoCotacoes.addEventListener("click", async () => {
        if (!cotacoesDisponiveis) return;
        const carteira = carregarPosicoes();
        if (carteira.length === 0) return;

        consultandoCotacoes = true;
        statusCotacoes.classList.remove("error");
        statusCotacoes.textContent = `Consultando cotações de ${carteira.length} ativo(s)...`;
        renderizar();

        try {
            const resposta = await fetch("/api/carteira/cotacoes", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ symbols: carteira.map(({ ativo }) => ativo) }),
                cache: "no-store"
            });
            const resultado = await resposta.json();
            if (!resposta.ok) throw new Error(resultado.error || "Não foi possível consultar as cotações.");
            if (
                !Array.isArray(resultado.quotes)
                || !resultado.quotes.every((item) =>
                    item
                    && typeof item.requestedSymbol === "string"
                    && typeof item.symbol === "string"
                    && Number.isFinite(item.price)
                    && typeof item.time === "string"
                )
            ) {
                throw new Error("A resposta da API de cotações é inválida.");
            }

            cotacoes = new Map(resultado.quotes.map((item) => [item.requestedSymbol, item]));
            renderizar();
            const ausentes = carteira.length - cotacoes.size;
            const mensagemSucesso = ausentes > 0
                ? `Cotações consultadas. ${ausentes} ativo(s) não retornaram cotação; confira o horário informado em cada linha.`
                : "Cotações consultadas. Confira o horário informado em cada linha.";
            try {
                window.localStorage.setItem(
                    COTACOES_STORAGE_KEY,
                    JSON.stringify(Array.from(cotacoes.values()))
                );
                statusCotacoes.textContent = mensagemSucesso;
            } catch (erroPersistencia) {
                statusCotacoes.textContent =
                    `Cotações consultadas, mas não foi possível salvá-las neste navegador: ${erroPersistencia.message}`;
                statusCotacoes.classList.add("error");
            }
        } catch (erroConsulta) {
            const mensagemCache = cotacoes.size > 0
                ? " As últimas cotações salvas foram mantidas."
                : "";
            statusCotacoes.textContent =
                `Não foi possível atualizar as cotações: ${erroConsulta.message}.${mensagemCache}`;
            statusCotacoes.classList.add("error");
        } finally {
            consultandoCotacoes = false;
            renderizar();
        }
    });

    function renderizarAtivosSimulacao(carteira) {
        const ativoSelecionado = ativoSimulacao.value;
        const simulaveis = carteira.filter(({ quantidade }) => quantidade !== undefined);
        ativoSimulacao.replaceChildren();

        simulaveis.forEach(({ ativo }) => {
            ativoSimulacao.add(new Option(ativo, ativo));
        });

        formSimulacao.hidden = simulaveis.length === 0;
        semPosicoesSimulacao.hidden = simulaveis.length > 0;
        resultadoSimulacao.hidden = true;
        erroSimulacao.hidden = true;

        if (simulaveis.length > 0) {
            ativoSimulacao.value = simulaveis.some(({ ativo }) => ativo === ativoSelecionado)
                ? ativoSelecionado
                : simulaveis[0].ativo;
        }
    }

    function atualizarOperacaoSimulacao() {
        const compra = operacaoSimulacao.value === "compra";
        grupoCustosSimulacao.hidden = !compra;
        custosSimulacao.disabled = !compra;
        resultadoSimulacao.hidden = true;
        erroSimulacao.hidden = true;
    }

    operacaoSimulacao.addEventListener("change", atualizarOperacaoSimulacao);
    ativoSimulacao.addEventListener("change", () => {
        resultadoSimulacao.hidden = true;
        erroSimulacao.hidden = true;
    });

    [ativoSimulacao, quantidadeSimulacao, precoSimulacao, custosSimulacao].forEach((campo) => {
        campo.addEventListener("input", () => {
            resultadoSimulacao.hidden = true;
            erroSimulacao.hidden = true;
        });
    });

    formSimulacao.addEventListener("submit", (event) => {
        event.preventDefault();
        erroSimulacao.hidden = true;

        try {
            const posicao = carregarPosicoes().find(({ ativo }) => ativo === ativoSimulacao.value);
            if (!posicao || posicao.quantidade === undefined) {
                throw new Error("Selecione um ativo com quantidade informada na carteira.");
            }

            const simulacao = Calculos.simularPrecoMedio({
                quantidadeAtual: posicao.quantidade,
                precoMedioAtual: posicao.precoMedio,
                tipoOperacao: operacaoSimulacao.value,
                quantidadeOperacao: quantidadeSimulacao.valueAsNumber,
                precoOperacao: precoSimulacao.valueAsNumber,
                custosCompra: custosSimulacao.disabled ? 0 : custosSimulacao.valueAsNumber
            });

            document.getElementById("pm-atual-simulacao").textContent =
                formatarPrecoMedio(posicao.precoMedio);
            document.getElementById("pm-final-simulacao").textContent =
                formatarPrecoMedio(simulacao.precoMedioFinal);
            document.getElementById("quantidade-final-simulacao").textContent =
                simulacao.quantidadeFinal.toLocaleString("pt-BR", { maximumFractionDigits: 4 });
            document.getElementById("valor-operacao-simulacao").textContent =
                formatarMoeda(simulacao.valorOperacao);
            resultadoSimulacao.hidden = false;
        } catch (erroCalculo) {
            erroSimulacao.textContent = erroCalculo.message;
            erroSimulacao.hidden = false;
            resultadoSimulacao.hidden = true;
        }
    });

    window.addEventListener("storage", (event) => {
        if (event.key === STORAGE_KEY) renderizar();
        if (event.key === COTACOES_STORAGE_KEY) {
            cotacoes = carregarCotacoes();
            renderizar();
        }
    });

    cotacoes = carregarCotacoes();
    if (cotacoes.size > 0 && !statusCotacoes.textContent) {
        statusCotacoes.textContent = "Últimas cotações salvas. Consulte novamente para atualizar.";
    }
    if (!cotacoesDisponiveis) {
        statusCotacoes.textContent =
            "Para consultar cotações, abra a carteira pelo servidor Flask: http://localhost:5000/bolsa/carteira.html.";
    }

    renderizar();
}());
