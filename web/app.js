"use strict";

const STORAGE_KEY = "calculadora-covered-call-carteira-v1";
const campoAtivo = document.getElementById("ativo");
const campoPrecoMedio = document.getElementById("precoMedio");
const listaAtivos = document.getElementById("ativos-carteira");
const listaCarteira = document.getElementById("lista-carteira");
const mensagem = document.getElementById("mensagem");
const resultados = document.getElementById("results");
const alertaSobra = document.getElementById("alert-sobra");
const seletorAtivo = document.querySelector(".seletor-ativo");
let carteira = carregarCarteira();
let ativosVisiveis = [];
let indiceAtivo = -1;
const vencimento = document.getElementById("vencimento");
const opcaoCall = document.getElementById("opcao-call");
const botaoCopiarTicker = document.getElementById("copiar-ticker");
const campoStrike = document.getElementById("strike");
const mensagemOpcoes = document.getElementById("opcoes-mensagem");
const botaoOpcoes = document.getElementById("buscar-opcoes");
let consultaOpcoes;
let ativoConsultado = "";

function limparSelecao(select, texto) {
    if (select === opcaoCall && select.value && campoStrike.value === select.value) {
        campoStrike.value = "";
    }
    select.replaceChildren(new Option(texto, ""));
    select.disabled = true;
    if (select === opcaoCall) botaoCopiarTicker.disabled = true;
}

function limparOpcoes() {
    if (consultaOpcoes) consultaOpcoes.abort();
    consultaOpcoes = null;
    ativoConsultado = "";
    limparSelecao(vencimento, "Busque um ativo primeiro");
    limparSelecao(opcaoCall, "Selecione um vencimento");
    mensagemOpcoes.textContent = "";
    botaoOpcoes.disabled = false;
}

async function consultarOpcoes(caminho, parametros, controller) {
    if (window.location.protocol === "file:") {
        throw new Error("Abra a calculadora pelo servidor Flask para consultar opções.");
    }
    const response = await fetch(`/api/options/${caminho}?${new URLSearchParams(parametros)}`, {
        signal: controller.signal
    });
    const dados = await response.json();
    if (!response.ok) throw new Error(dados.error || "Não foi possível consultar opções.");
    return dados;
}

botaoOpcoes.addEventListener("click", async () => {
    limparOpcoes();
    const ticker = campoAtivo.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,12}$/.test(ticker)) {
        mensagemOpcoes.textContent = "Informe um ticker válido para buscar opções.";
        return;
    }
    const controller = new AbortController();
    consultaOpcoes = controller;
    botaoOpcoes.disabled = true;
    mensagemOpcoes.textContent = "Consultando vencimentos...";
    try {
        const dados = await consultarOpcoes("expirations", { underlying: ticker }, controller);
        if (consultaOpcoes !== controller) return;
        if (!Array.isArray(dados.expirations)) throw new Error("Resposta de vencimentos inválida.");
        if (!dados.expirations.length) {
            mensagemOpcoes.textContent = "Nenhum vencimento encontrado para este ativo.";
            return;
        }
        ativoConsultado = ticker;
        limparSelecao(vencimento, "Selecione um vencimento");
        dados.expirations.forEach((data) => {
            vencimento.add(new Option(data.split("-").reverse().join("/"), data));
        });
        vencimento.disabled = false;
        mensagemOpcoes.textContent = "Selecione um vencimento para buscar as calls.";
    } catch (error) {
        if (error.name !== "AbortError" && consultaOpcoes === controller) {
            mensagemOpcoes.textContent = `Não foi possível buscar vencimentos: ${error.message}`;
        }
    } finally {
        if (consultaOpcoes === controller) {
            consultaOpcoes = null;
            botaoOpcoes.disabled = false;
        }
    }
});

vencimento.addEventListener("change", async () => {
    if (consultaOpcoes) consultaOpcoes.abort();
    consultaOpcoes = null;
    limparSelecao(opcaoCall, "Selecione um vencimento");
    resultados.hidden = true;
    if (!vencimento.value) {
        mensagemOpcoes.textContent = "Selecione um vencimento para buscar as calls.";
        return;
    }
    const controller = new AbortController();
    consultaOpcoes = controller;
    mensagemOpcoes.textContent = "Consultando calls...";
    try {
        const dados = await consultarOpcoes("chain", {
            underlying: ativoConsultado, expirationDate: vencimento.value
        }, controller);
        if (consultaOpcoes !== controller) return;
        if (!Array.isArray(dados.series)) throw new Error("Resposta da cadeia de opções inválida.");
        if (!dados.series.length) {
            mensagemOpcoes.textContent = "Nenhuma call encontrada para este vencimento.";
            return;
        }
        limparSelecao(opcaoCall, "Selecione uma call");
        dados.series.sort((a, b) => a.strike - b.strike || a.symbol.localeCompare(b.symbol));
        dados.series.forEach(({ symbol, strike }) => {
            const opcao = new Option(`${symbol} — ${formatarMoeda(strike)}`, String(strike));
            opcao.dataset.symbol = symbol;
            opcaoCall.add(opcao);
        });
        opcaoCall.disabled = false;
        mensagemOpcoes.textContent = "Selecione uma call e confirme as condições no broker.";
    } catch (error) {
        if (error.name !== "AbortError" && consultaOpcoes === controller) {
            mensagemOpcoes.textContent = `Não foi possível buscar calls: ${error.message}`;
        }
    } finally {
        if (consultaOpcoes === controller) consultaOpcoes = null;
    }
});

opcaoCall.addEventListener("change", () => {
    if (opcaoCall.value) campoStrike.value = opcaoCall.value;
    botaoCopiarTicker.disabled = !opcaoCall.value;
    resultados.hidden = true;
});

function copiarTextoFallback(texto) {
    const campoTemporario = document.createElement("textarea");
    campoTemporario.value = texto;
    campoTemporario.setAttribute("readonly", "");
    campoTemporario.style.position = "fixed";
    campoTemporario.style.opacity = "0";
    document.body.append(campoTemporario);
    let copiou;
    try {
        campoTemporario.select();
        copiou = document.execCommand("copy");
    } finally {
        campoTemporario.remove();
    }
    if (!copiou) throw new Error("O navegador não permitiu copiar o ticker.");
}

botaoCopiarTicker.addEventListener("click", async () => {
    const ticker = opcaoCall.selectedOptions[0]?.dataset.symbol;
    if (!ticker) return;

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(ticker);
        } else {
            copiarTextoFallback(ticker);
        }
        mensagemOpcoes.textContent = `Ticker ${ticker} copiado.`;
    } catch (error) {
        mensagemOpcoes.textContent = `Não foi possível copiar o ticker: ${error.message}`;
    }
});

campoStrike.addEventListener("input", () => {
    opcaoCall.value = "";
    botaoCopiarTicker.disabled = true;
    resultados.hidden = true;
});

function mostrarMensagem(texto) {
    mensagem.textContent = texto;
    mensagem.hidden = texto.length === 0;
}

function normalizarAtivo(ativo) {
    if (!ativo || typeof ativo.ativo !== "string" || typeof ativo.precoMedio !== "number") {
        throw new TypeError("Um ativo salvo tem dados inválidos.");
    }

    const ticker = ativo.ativo.trim().toUpperCase();
    if (!ticker || ticker.length > 20 || !Number.isFinite(ativo.precoMedio) || ativo.precoMedio <= 0) {
        throw new TypeError("Um ativo salvo tem ticker ou preço médio inválido.");
    }

    const normalizado = { ativo: ticker, precoMedio: ativo.precoMedio };
    if (ativo.quantidade !== undefined) {
        if (!Number.isFinite(ativo.quantidade) || ativo.quantidade <= 0) {
            throw new TypeError("Um ativo salvo tem quantidade inválida.");
        }
        normalizado.quantidade = ativo.quantidade;
    }
    if (typeof ativo.origemPm === "string") normalizado.origemPm = ativo.origemPm;
    return normalizado;
}

function carregarCarteira() {
    try {
        const dados = window.localStorage.getItem(STORAGE_KEY);
        if (dados === null) return [];

        const carteiraSalva = JSON.parse(dados);
        if (!Array.isArray(carteiraSalva)) {
            throw new TypeError("O formato da carteira salva é inválido.");
        }
        return carteiraSalva.map(normalizarAtivo);
    } catch (error) {
        mostrarMensagem(`Não foi possível carregar a carteira local: ${error.message}`);
        return [];
    }
}

function salvarCarteira(novaCarteira) {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(novaCarteira));
        carteira = novaCarteira;
        mostrarMensagem("");
        renderizarCarteira();
        mostrarAtivos(false);
        return true;
    } catch (error) {
        mostrarMensagem(`Não foi possível salvar a carteira neste navegador: ${error.message}`);
        return false;
    }
}

function formatarMoeda(valor) {
    return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function preencherPrecoMedio() {
    limparOpcoes();
    const ticker = campoAtivo.value.trim().toUpperCase();
    const investimento = carteira.find(({ ativo }) => ativo === ticker);
    campoPrecoMedio.value = investimento ? investimento.precoMedio.toFixed(2) : "";
    resultados.hidden = true;
    alertaSobra.hidden = true;
}

function fecharLista() {
    listaAtivos.hidden = true;
    campoAtivo.setAttribute("aria-expanded", "false");
    campoAtivo.removeAttribute("aria-activedescendant");
    indiceAtivo = -1;
}

function mostrarAtivos(filtrar) {
    const busca = filtrar ? campoAtivo.value.trim().toUpperCase() : "";
    ativosVisiveis = carteira.filter(({ ativo }) => ativo.includes(busca));
    listaAtivos.replaceChildren();
    indiceAtivo = -1;
    campoAtivo.removeAttribute("aria-activedescendant");

    ativosVisiveis.forEach(({ ativo, precoMedio }, indice) => {
        const opcao = document.createElement("li");
        const ticker = document.createElement("span");
        const preco = document.createElement("span");
        opcao.id = `opcao-ativo-${indice}`;
        opcao.className = "opcao-ativo";
        opcao.setAttribute("role", "option");
        opcao.setAttribute("aria-selected", "false");
        ticker.textContent = ativo;
        preco.textContent = `PM ${formatarMoeda(precoMedio)}`;
        opcao.append(ticker, preco);
        opcao.addEventListener("click", () => selecionarAtivo(indice));
        listaAtivos.appendChild(opcao);
    });

    listaAtivos.hidden = ativosVisiveis.length === 0;
    campoAtivo.setAttribute("aria-expanded", String(!listaAtivos.hidden));
}

function selecionarAtivo(indice) {
    campoAtivo.value = ativosVisiveis[indice].ativo;
    preencherPrecoMedio();
    fecharLista();
    campoAtivo.focus();
}

function renderizarCarteira() {
    listaCarteira.replaceChildren();

    carteira.forEach(({ ativo, precoMedio }) => {
        const item = document.createElement("li");
        const texto = document.createElement("span");
        const remover = document.createElement("button");
        item.className = "item-carteira";
        const quantidade = carteira.find((investimento) => investimento.ativo === ativo)?.quantidade;
        texto.textContent = `${ativo}${quantidade ? ` — ${quantidade} un.` : ""} — PM ${formatarMoeda(precoMedio)}`;
        remover.type = "button";
        remover.textContent = "Remover";
        remover.setAttribute("aria-label", `Remover ${ativo} da carteira`);
        remover.addEventListener("click", () => {
            const novaCarteira = carteira.filter((investimento) => investimento.ativo !== ativo);
            salvarCarteira(novaCarteira);
            if (campoAtivo.value.trim().toUpperCase() === ativo) {
                campoPrecoMedio.value = "";
                resultados.hidden = true;
                alertaSobra.hidden = true;
            }
        });
        item.append(texto, remover);
        listaCarteira.appendChild(item);
    });
}

document.getElementById("form-carteira").addEventListener("submit", (event) => {
    event.preventDefault();
    const ticker = document.getElementById("novo-ativo").value.trim().toUpperCase();
    const precoMedio = Number(document.getElementById("novo-preco-medio").value);

    try {
        const investimento = normalizarAtivo({ ativo: ticker, precoMedio });
        if (carteira.some(({ ativo }) => ativo === ticker)) {
            throw new Error("Esse ticker já está na carteira.");
        }

        if (salvarCarteira([...carteira, investimento])) {
            event.currentTarget.reset();
        }
    } catch (error) {
        mostrarMensagem(error.message);
    }
});

document.getElementById("form-importacao").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const arquivo = document.getElementById("arquivo-carteira").files[0];
    if (!arquivo) {
        mostrarMensagem("Selecione um arquivo CSV para importar.");
        return;
    }

    try {
        const ativosImportados = CarteiraCsv.lerCarteiraCsv(await arquivo.text());
        const carteiraMesclada = new Map(carteira.map((investimento) => [investimento.ativo, investimento]));
        ativosImportados.forEach((investimento) => {
            const atual = carteiraMesclada.get(investimento.ativo);
            if (atual?.quantidade && investimento.quantidade === undefined) {
                investimento.quantidade = atual.quantidade;
            }
            carteiraMesclada.set(investimento.ativo, investimento);
        });

        if (salvarCarteira([...carteiraMesclada.values()])) {
            form.reset();
            mostrarMensagem(`${ativosImportados.length} ativo(s) importado(s) com sucesso.`);
        }
    } catch (error) {
        mostrarMensagem(`Não foi possível importar o CSV: ${error.message}`);
    }
});

document.getElementById("calculadora-form").addEventListener("submit", (event) => {
    event.preventDefault();
    mostrarMensagem("");

    try {
        const resultado = Calculos.calcularOperacao({
            quantidade: Number(document.getElementById("qtdAcoes").value),
            precoMedio: Number(campoPrecoMedio.value),
            premioCall: Number(document.getElementById("premioCall").value),
            precoRecompraCall: Number(document.getElementById("precoRecompraCall").value),
            strike: Number(document.getElementById("strike").value),
            custos: Number(document.getElementById("custos").value),
            aliquotaIr: Number(document.getElementById("aliquota-ir").value)
        });

        document.getElementById("res-contratos").textContent = resultado.contratos;
        document.getElementById("res-premio-bruto").textContent = formatarMoeda(resultado.premioBruto);
        document.getElementById("res-custos").textContent = `- ${formatarMoeda(resultado.custos)}`;
        document.getElementById("res-ir-po").textContent = `- ${formatarMoeda(resultado.irPo)}`;
        document.getElementById("res-premio-bruto-2").textContent = formatarMoeda(resultado.premioBruto);
        document.getElementById("res-custos-2").textContent = `- ${formatarMoeda(resultado.custos)}`;
        document.getElementById("res-ir-ex").textContent = `- ${formatarMoeda(resultado.irExercida)}`;
        document.getElementById("res-acoes-mantidas").textContent = resultado.acoesMantidas;
        document.getElementById("res-premio-recompra").textContent = formatarMoeda(resultado.premioBruto);
        document.getElementById("res-custo-recompra").textContent = `- ${formatarMoeda(resultado.custoRecompraCall)}`;
        document.getElementById("res-custos-recompra").textContent = `- ${formatarMoeda(resultado.custos)}`;
        document.getElementById("res-ir-recompra").textContent = `- ${formatarMoeda(resultado.irRecompra)}`;

        const elLucroAcoes = document.getElementById("res-lucro-acoes");
        elLucroAcoes.textContent = formatarMoeda(resultado.lucroAcoes);
        elLucroAcoes.className = resultado.lucroAcoes >= 0 ? "profit" : "loss";

        const elLucroPo = document.getElementById("res-lucro-po");
        elLucroPo.textContent = formatarMoeda(resultado.lucroLiquidoPo);
        elLucroPo.className = resultado.lucroLiquidoPo >= 0 ? "profit" : "loss";

        const elLucroEx = document.getElementById("res-lucro-ex");
        elLucroEx.textContent = formatarMoeda(resultado.lucroLiquidoExercida);
        elLucroEx.className = resultado.lucroLiquidoExercida >= 0 ? "profit" : "loss";

        const elLucroRecompra = document.getElementById("res-lucro-recompra");
        elLucroRecompra.textContent = formatarMoeda(resultado.lucroLiquidoRecompra);
        elLucroRecompra.className = resultado.lucroLiquidoRecompra >= 0 ? "profit" : "loss";

        alertaSobra.textContent = resultado.acoesSobra > 0
            ? `Nota: ${resultado.acoesSobra} ações não foram cobertas por nenhum contrato.`
            : "";
        alertaSobra.hidden = resultado.acoesSobra === 0;
        resultados.hidden = false;
    } catch (error) {
        mostrarMensagem(error.message);
        resultados.hidden = true;
    }
});

campoAtivo.addEventListener("focus", () => mostrarAtivos(false));
campoAtivo.addEventListener("click", () => {
    if (listaAtivos.hidden) mostrarAtivos(false);
});
campoAtivo.addEventListener("input", () => {
    preencherPrecoMedio();
    mostrarAtivos(true);
});
campoAtivo.addEventListener("keydown", (event) => {
    if (event.key === "Escape" || event.key === "Tab") {
        fecharLista();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (listaAtivos.hidden) mostrarAtivos(false);
        if (!ativosVisiveis.length) return;

        const anterior = listaAtivos.children[indiceAtivo];
        if (anterior) anterior.setAttribute("aria-selected", "false");
        indiceAtivo = event.key === "ArrowDown"
            ? Math.min(indiceAtivo + 1, ativosVisiveis.length - 1)
            : indiceAtivo < 0 ? ativosVisiveis.length - 1 : Math.max(indiceAtivo - 1, 0);
        const opcao = listaAtivos.children[indiceAtivo];
        opcao.setAttribute("aria-selected", "true");
        campoAtivo.setAttribute("aria-activedescendant", opcao.id);
        opcao.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && !listaAtivos.hidden && indiceAtivo >= 0) {
        event.preventDefault();
        selecionarAtivo(indiceAtivo);
    }
});
listaAtivos.addEventListener("pointerdown", (event) => event.preventDefault());
document.addEventListener("pointerdown", (event) => {
    if (!seletorAtivo.contains(event.target)) fecharLista();
});

renderizarCarteira();
