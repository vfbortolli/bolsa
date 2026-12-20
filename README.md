# Bolsa

Carteira, histórico de notas da XP, estimativa mensal de IR e calculadora de covered call.

## Estrutura

- `web/`: front-end (HTML, CSS e JS sem build). Tudo nessa pasta com extensão `.html`, `.css` ou `.js` é servido em `/bolsa/`.
- `servidor/`: servidor Flask. Autentica o acesso, faz proxy da brapi e extrai as operações das notas em PDF.
- `tests/`: testes da lógica do front-end (`npm test`).

As páginas podem ser abertas diretamente como arquivo, mas a extração das notas, as cotações, o catálogo de tipos e a consulta de opções exigem o servidor. Pelo servidor, a aplicação fica em `http://localhost:5000/bolsa/`. Os endereços antigos `/carteira/` e `/calculadora/` redirecionam para as novas páginas.

## Servidor

Variáveis de ambiente:

- `BRAPI_API_KEY`: chave da brapi. Fica somente no servidor e nunca é enviada ao navegador.
- `APP_PASSWORD` (obrigatória): senha de acesso. Sem ela, todas as rotas respondem 503.
- `APP_USER` (opcional, padrão `admin`): usuário de acesso.

O navegador pede usuário e senha ao abrir a aplicação, o que impede terceiros de usar sua chave da brapi. Ao publicar, use sempre HTTPS: a autenticação Basic envia a senha apenas codificada, sem criptografia própria.

Erros da brapi chegam ao navegador como 502 (ou 503 quando o limite de consultas é atingido), para não serem confundidos com a autenticação da aplicação. O catálogo de tipos de ativos fica em cache no servidor por 6 horas.

Executar localmente (PowerShell):

```powershell
Set-Location servidor
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:BRAPI_API_KEY = "sua-chave-da-brapi"
$env:APP_PASSWORD = "uma-senha-longa-e-aleatoria"
.\.venv\Scripts\python.exe app.py
```

Executar com Docker, a partir da raiz do repositório:

```powershell
docker build -t bolsa .
docker run -p 5000:5000 -e BRAPI_API_KEY -e APP_PASSWORD bolsa
```

Publicar no Render: em render.com, escolha **New → Blueprint**, conecte este repositório e informe `APP_PASSWORD` e `BRAPI_API_KEY` quando solicitado. O `render.yaml` cria o serviço com o `Dockerfile`. No plano gratuito o serviço hiberna sem uso, e o primeiro acesso depois disso pode levar cerca de um minuto. A rota `/healthz` fica sem senha apenas para a verificação de saúde do Render e não expõe dados.

## Testes

- Front-end: `npm test` na raiz (Node.js 22).
- Servidor: `.\.venv\Scripts\python.exe -m unittest`, dentro de `servidor/`.

O workflow `.github/workflows/testes.yml` roda as duas suítes a cada push na `main` e em pull requests. As dependências Python têm versão fixa em `servidor/requirements.txt`; o Docker e o CI usam Python 3.13.

## Dados no navegador e backup

Carteira, histórico, classificações fiscais, eventos societários e cotações ficam no `localStorage` do navegador. Esses dados não são enviados ao site, não acompanham o usuário entre dispositivos e podem ser apagados ao limpar os dados do navegador.

Em “Histórico e notas”, a seção **Backup dos dados** exporta carteira, histórico, classificações e eventos societários para um arquivo JSON e restaura esse arquivo depois, inclusive em outro navegador. A restauração substitui os dados atuais após confirmação. As cotações não entram no backup. O arquivo contém sua carteira e suas operações: guarde-o em local seguro.

## Notas da XP

Em “Histórico e notas”, selecione a pasta de notas XP para calcular posições e consultar compras e vendas por data, ativo, preço negociado e custos rateados. Os PDFs são processados pelo servidor e não são armazenados. A importação substitui carteira e histórico após confirmação, portanto selecione todas as notas necessárias a cada importação. O cálculo considera apenas as operações incluídas e os eventos societários registrados; transferências não são incorporadas.

O ticker é lido da especificação da nota. Quando a nota não traz o ticker, ele é deduzido do nome de pregão exato e da classe (ON, PN, PNB, UNT, CI) pela tabela `TICKERS_POR_NOME` em `servidor/carteira_notas.py`. Um ativo fora da tabela gera erro em vez de um palpite: inclua-o na tabela.

Os custos de cada nota são a diferença entre o valor líquido e o valor negociado, rateados pelo valor de cada operação. Uma liquidação que indique custo negativo é rejeitada. O IRRF retido nas vendas é separado dos custos e registrado em cada venda. Na mesma data, compras são processadas antes de vendas, porque a ordem entre notas diferentes do mesmo dia não é conhecida.

## Eventos societários

Conversões e liquidações não aparecem nas notas e são registradas em “Histórico e notas”, no painel **Eventos societários**. Ao registrar, excluir um evento ou importar notas, a carteira é recalculada a partir das notas e dos eventos, substituindo edições manuais.

- **Conversão:** toda a posição de origem vira o ativo de destino na proporção informada e leva o custo total (o preço médio é herdado). O dinheiro pago por unidade é tratado como venda com custo zero no mês do evento e entra no limite de R$ 20 mil de vendas de ações. A proporção precisa resultar em quantidade inteira.
- **Liquidação em cotas:** a posição de origem é encerrada sem entrar na apuração mensal, pois o IR foi retido na fonte em definitivo. O destino recebe a parte inteira de posição × proporção ao custo unitário informado pela administradora. A fração, quando o leilão é informado, vira venda comum com esse custo.

A tabela de eventos mostra a quantidade de origem, o recebido, o dinheiro ou a fração e o custo levado ao destino: confira com o extrato da corretora. O tratamento fiscal de cada evento é uma escolha do usuário; confirme com a Receita Federal ou profissional habilitado.

## Estimativa mensal de IR

Na tela de histórico há uma estimativa mensal de IR para operações comuns à vista e no mercado fracionário de ações, FIIs e ETFs de ações. Confira os tipos dos ativos e escolha o mês.

- A apuração percorre todas as notas importadas desde a primeira venda. Por isso o histórico de notas precisa estar completo: não há campos de ajuste manual nem operações de outras corretoras.
- Prejuízos são transportados automaticamente, separados entre operações comuns (ações e ETFs) e FIIs. Prejuízo de ações em mês isento é compensável; lucro isento não consome prejuízo.
- O IRRF retido nas vendas é compensado no mês e, se sobrar, nos meses seguintes do mesmo ano. O saldo de dezembro não passa para janeiro: ele vai para a declaração anual. Históricos importados antes da separação do IRRF devem ser reimportados.
- Imposto inferior a R$ 10 é somado aos meses seguintes até atingir o mínimo.
- Quando há valor a recolher, a tela mostra os dados para o Sicalc: código 6015, período de apuração (último dia do mês), vencimento (último dia útil do mês seguinte, considerando fins de semana, feriados bancários nacionais, Carnaval, Sexta-feira Santa, Corpus Christi e 31/12) e valor do principal. Não calcula multa nem juros e supõe que as DARFs anteriores foram pagas.
- Compra e venda do mesmo ativo no mesmo dia (day trade de ações) ou operações em outros mercados bloqueiam a estimativa.
- O day trade de futuros (veja abaixo) entra no mesmo DARF 6015: o imposto de 20% sobre o ganho líquido de day trade é somado ao das operações comuns, o IRRF de 1% do day trade compensa o imposto total do mês, e a regra do mínimo de R$ 10 vale para a soma. Prejuízo de day trade só compensa ganho de day trade, e prejuízo comum só compensa ganho comum.
- Eventos societários entram somente quando registrados. Day trade de ações, opções, BDRs e ETFs de renda fixa não são calculados.

O resultado não é uma DARF oficial e exige conferência, inclusive quanto a operações em outras corretoras e histórico completo; consulte a Receita Federal ou profissional habilitado.

A classificação sugere automaticamente ações, units e FIIs pelo catálogo público atual da brapi, sem enviar os ativos da carteira ao serviço. ETFs exigem confirmação manual, pois o catálogo não distingue seu regime tributário; ativos não encontrados também precisam ser classificados. As escolhas manuais ficam salvas no navegador e prevalecem sobre as sugestões.

## Day trade

A importação das notas em “Histórico e notas” também lê a parte BM&F (futuros) das notas da XP. Os day trades aparecem na aba **Day trade**, com o resultado por pregão (ajustes, taxas da B3 e corretagem, ISS, IRRF de 1% e resultado líquido) e por mês (prejuízo de day trade transportado, base tributável e IR de 20%). O valor do DARF, que soma o day trade às operações comuns, fica na estimativa mensal de IR.

Cada nota BM&F é conferida antes de ser aceita: a soma dos ajustes das operações deve bater com o ajuste de day trade, as taxas com o total de custos operacionais, e ajustes menos custos, impostos e IRRF com o líquido da nota. Só day trade em futuros é suportado: notas com operação de posição (tipo diferente de DAY TRADE ou ajuste de posição) são rejeitadas. Notas importadas antes desta aba precisam ser importadas de novo.

## Carteira

A carteira é editada na própria tabela de posições. “Adicionar ativo” abre uma linha nova no topo da tabela; em cada posição, “Editar” permite alterar a quantidade e o preço médio, e “Excluir” remove o ativo após confirmação. Enter salva e Esc cancela a edição. Quando o preço médio é alterado manualmente, a origem do PM passa a ser “Editado manualmente”.

“Importar CSV” lê um arquivo separado por ponto e vírgula, com vírgula decimal, colunas `ativo` e `preco_medio` e a coluna opcional `quantidade`. A importação mescla os dados: tickers já existentes têm o preço médio atualizado (e mantêm a quantidade, se o CSV não trouxer essa coluna), e os demais ativos são preservados.

Na tela de posições, use “Consultar cotações” para buscar manualmente os preços na brapi. A cotação, o horário e os cálculos ficam salvos neste navegador; consulte novamente para atualizar. Valor atual e resultado não realizado são calculados quando a quantidade está cadastrada. A disponibilidade depende do plano da brapi.

Filtre as posições por trecho do ticker, tipo e resultado positivo ou negativo. Os totais ao final da tabela acompanham os filtros e incluem somente posições com cotação e quantidade informadas; resultados iguais a zero não entram nos filtros positivo ou negativo.

Clique no ticker de uma posição com cotação para abrir o simulador com o ativo e o preço preenchidos. Informe a quantidade da operação; a quantidade atual do ativo precisa estar cadastrada na carteira. A cotação usada pode ser antiga: confira seu horário antes de simular.

## Calculadora de covered call

A calculadora usa os ativos e preços médios da carteira para preencher o formulário; a edição da carteira é feita na tela Carteira.

A consulta de vencimentos e calls exige o servidor; a simulação manual funciona também com o arquivo aberto diretamente.

O cenário de recompra considera o preço informado por ação para recomprar as calls vendidas; o resultado é o prêmio recebido menos a recompra e os custos, com IR estimado sobre eventual lucro positivo. As ações permanecem na carteira e sua variação não é incluída nesse resultado. Os cálculos são aproximados. A alíquota de IR pode ser ajustada na tela, mas isso não substitui a verificação das regras tributárias aplicáveis à operação.
