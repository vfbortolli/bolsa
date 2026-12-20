"use strict";

(function () {
    const erro = document.getElementById("erro-daytrade");
    const semDados = document.getElementById("sem-daytrade");
    const painelMensal = document.getElementById("painel-mensal");
    const painelPregoes = document.getElementById("painel-pregoes");
    const listaMensal = document.getElementById("lista-mensal");
    const listaPregoes = document.getElementById("lista-pregoes");
    const filtroMes = document.getElementById("filtro-mes");
    let dias = [];

    const moeda = (valor) => valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const dataBr = (data) => data.split("-").reverse().join("/");
    const mesBr = (mes) => mes.split("-").reverse().join("/");
    const classeResultado = (valor) => (valor > 0 ? "quote-positive" : valor < 0 ? "quote-negative" : "");

    function celula(texto, classe) {
        const elemento = document.createElement("td");
        elemento.textContent = texto;
        if (classe) elemento.className = classe;
        return elemento;
    }

    function renderizarMensal() {
        listaMensal.replaceChildren();
        DayTrade.resumoMensal(dias).slice().reverse().forEach((mes) => {
            const linha = document.createElement("tr");
            linha.append(
                celula(mesBr(mes.mes)),
                celula(String(mes.pregoes)),
                celula(moeda(mes.bruto), classeResultado(mes.bruto)),
                celula(moeda(mes.custos + mes.impostos)),
                celula(moeda(mes.liquido), classeResultado(mes.liquido)),
                celula(moeda(mes.perdasAnteriores)),
                celula(moeda(mes.base)),
                celula(moeda(mes.imposto)),
                celula(moeda(mes.irrf)),
                celula(moeda(mes.perdasRestantes))
            );
            listaMensal.appendChild(linha);
        });
    }

    function renderizarPregoes() {
        listaPregoes.replaceChildren();
        dias.filter((dia) => !filtroMes.value || dia.date.startsWith(filtroMes.value)).slice().reverse().forEach((dia) => {
            const bloco = document.createElement("details");
            bloco.className = "daytrade-day";
            const resumo = document.createElement("summary");
            const titulo = document.createElement("strong");
            titulo.textContent = dataBr(dia.date);
            const contratos = document.createElement("span");
            contratos.textContent = `${[...new Set(dia.trades.map((item) => item.contract))].join(", ")} · ${dia.trades.length} operação(ões)`;
            const liquido = document.createElement("span");
            liquido.className = `daytrade-net ${classeResultado(dia.net)}`;
            liquido.textContent = moeda(dia.net);
            resumo.append(titulo, contratos, liquido);

            const valores = document.createElement("dl");
            valores.className = "daytrade-values";
            [
                ["Resultado bruto (ajustes)", dia.gross],
                ["Taxas B3 e corretagem", dia.fees],
                ["ISS e outros impostos", dia.taxes],
                ["Resultado líquido", dia.net],
                ["IRRF de day trade retido", dia.irrf]
            ].forEach(([nome, valor]) => {
                const grupo = document.createElement("div");
                const termo = document.createElement("dt");
                const detalhe = document.createElement("dd");
                termo.textContent = nome;
                detalhe.textContent = moeda(valor);
                grupo.append(termo, detalhe);
                valores.appendChild(grupo);
            });

            const tabela = document.createElement("table");
            const cabecalho = document.createElement("thead");
            const linhaCabecalho = document.createElement("tr");
            ["Operação", "Contrato", "Quantidade", "Preço (pontos)", "Ajuste"].forEach((texto) => {
                const th = document.createElement("th");
                th.scope = "col";
                th.textContent = texto;
                linhaCabecalho.appendChild(th);
            });
            cabecalho.appendChild(linhaCabecalho);
            const corpo = document.createElement("tbody");
            dia.trades.forEach((item) => {
                const linha = document.createElement("tr");
                linha.append(
                    celula(item.side === "C" ? "Compra" : "Venda"),
                    celula(item.contract),
                    celula(item.quantity.toLocaleString("pt-BR")),
                    celula(item.price.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })),
                    celula(moeda(item.adjustment), classeResultado(item.adjustment))
                );
                corpo.appendChild(linha);
            });
            tabela.append(cabecalho, corpo);
            const envoltorio = document.createElement("div");
            envoltorio.className = "table-wrap";
            envoltorio.appendChild(tabela);

            bloco.append(resumo, valores, envoltorio);
            listaPregoes.appendChild(bloco);
        });
    }

    function atualizarFiltro() {
        const selecionado = filtroMes.value;
        filtroMes.replaceChildren(new Option("Todos", ""));
        [...new Set(dias.map((dia) => dia.date.slice(0, 7)))].sort().reverse().forEach((mes) => {
            filtroMes.add(new Option(mesBr(mes), mes));
        });
        if ([...filtroMes.options].some((opcao) => opcao.value === selecionado)) filtroMes.value = selecionado;
    }

    function carregar() {
        try {
            const salvo = window.localStorage.getItem(DayTrade.CHAVE);
            dias = salvo === null ? [] : DayTrade.validar(JSON.parse(salvo));
            erro.hidden = true;
        } catch (falha) {
            dias = [];
            erro.textContent = `Não foi possível carregar os day trades: ${falha.message} Importe as notas novamente.`;
            erro.hidden = false;
        }
        semDados.hidden = dias.length > 0 || !erro.hidden;
        painelMensal.hidden = !dias.length;
        painelPregoes.hidden = !dias.length;
        atualizarFiltro();
        renderizarMensal();
        renderizarPregoes();
    }

    filtroMes.addEventListener("change", renderizarPregoes);
    window.addEventListener("storage", (event) => {
        if (event.key === DayTrade.CHAVE) carregar();
    });
    carregar();
}());
