(function (root, factory) {
    const carteiraCsv = factory();

    if (typeof module !== "undefined" && module.exports) {
        module.exports = carteiraCsv;
    } else {
        root.CarteiraCsv = carteiraCsv;
    }
}(globalThis, function () {
    "use strict";

    function lerCarteiraCsv(conteudo) {
        if (typeof conteudo !== "string" || conteudo.trim() === "") {
            throw new TypeError("O arquivo está vazio.");
        }

        const linhas = conteudo
            .replace(/^\uFEFF/, "")
            .split(/\r?\n/)
            .map((linha) => linha.trim())
            .filter(Boolean);

        if (linhas.length < 2) {
            throw new TypeError("O CSV precisa ter cabeçalho e pelo menos um ativo.");
        }

        const cabecalho = linhas[0].split(";").map((campo) => campo.trim().toLowerCase().replace(/[\s_]/g, ""));
        const indiceAtivo = cabecalho.findIndex((campo) => campo === "ativo" || campo === "ticker");
        const indicePreco = cabecalho.findIndex((campo) => campo === "precomedio" || campo === "pm");
        const indiceQuantidade = cabecalho.findIndex((campo) => campo === "quantidade" || campo === "qtd");
        if (indiceAtivo < 0 || indicePreco < 0 || indiceAtivo === indicePreco) {
            throw new TypeError("Use as colunas ativo e preco_medio, separadas por ponto e vírgula.");
        }

        const ativos = [];
        const tickers = new Set();
        for (const [indice, linha] of linhas.slice(1).entries()) {
            const campos = linha.split(";").map((campo) => campo.trim().replace(/^"(.*)"$/, "$1").replace(/""/g, '"'));
            if (campos.length !== cabecalho.length) {
                throw new TypeError(`A linha ${indice + 2} tem quantidade incorreta de colunas.`);
            }

            const ativo = campos[indiceAtivo].toUpperCase();
            const precoMedio = Number(campos[indicePreco].replace(",", "."));
            const quantidade = indiceQuantidade < 0
                ? undefined
                : Number(campos[indiceQuantidade].replace(",", "."));
            if (!ativo || ativo.length > 20 || !Number.isFinite(precoMedio) || precoMedio <= 0) {
                throw new TypeError(`Ticker ou preço médio inválido na linha ${indice + 2}.`);
            }
            if (indiceQuantidade >= 0 && (!Number.isFinite(quantidade) || quantidade <= 0)) {
                throw new TypeError(`Quantidade inválida na linha ${indice + 2}.`);
            }
            if (tickers.has(ativo)) {
                throw new TypeError(`O ticker ${ativo} aparece mais de uma vez no CSV.`);
            }

            tickers.add(ativo);
            ativos.push({
                ativo,
                precoMedio,
                ...(quantidade === undefined ? {} : { quantidade })
            });
        }

        return ativos;
    }

    return { lerCarteiraCsv };
}));
