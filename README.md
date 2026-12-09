# Calculadora de Covered Call

O front-end fica na raiz deste repositório e o servidor Flask em `servidor/`. As páginas podem ser abertas diretamente como arquivo, mas a extração das notas, as cotações e a consulta de vencimentos e calls da brapi exigem o servidor; nesse caso, abra a página inicial em `http://localhost:5000/bolsa/`. A página inicial e o menu permitem acessar a carteira, o histórico e a calculadora.

## Servidor

Variáveis de ambiente:

- `BRAPI_API_KEY`: chave da brapi. Fica somente no servidor e nunca é enviada ao navegador.
- `APP_PASSWORD` (obrigatória): senha de acesso. Sem ela, todas as rotas respondem 503.
- `APP_USER` (opcional, padrão `admin`): usuário de acesso.

O navegador pede usuário e senha ao abrir a aplicação, o que impede terceiros de usar sua chave da brapi. Ao publicar, use sempre HTTPS: a autenticação Basic envia a senha apenas codificada, sem criptografia própria.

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

Testes do servidor: `.\.venv\Scripts\python.exe -m unittest`, dentro de `servidor/`.

## Uso

A consulta de vencimentos e calls não funciona ao abrir o arquivo diretamente; a simulação manual continua disponível.

Os ativos e preços médios adicionados à carteira são salvos no `localStorage` do navegador. Esses dados não são enviados ao site, não acompanham o usuário entre dispositivos e podem ser apagados ao limpar os dados do navegador.

No servidor, a tela `/carteira/` mostra os ativos e preços médios cadastrados e compartilha o mesmo `localStorage` da calculadora. A simulação fica na carteira. Em “Histórico e notas”, selecione a pasta de notas XP para calcular posições e consultar compras e vendas por data, ativo, preço negociado e custos rateados. Os PDFs são processados pelo servidor e não são armazenados; o histórico extraído fica salvo no navegador. A importação substitui carteira e histórico após confirmação, portanto selecione todas as notas necessárias a cada importação. Importações anteriores precisam ser refeitas para gerar o histórico. O cálculo considera apenas as operações incluídas e não incorpora transferências ou eventos societários ausentes das notas.

Na mesma tela há uma estimativa mensal de IR para operações comuns à vista e no mercado fracionário de ações, FIIs e ETFs de ações. Reimporte as notas para identificar o mercado, confira os tipos dos ativos e informe saldos e ajustes externos do mês. Os prejuízos anteriores devem ser informados manualmente a cada apuração; não são transportados automaticamente. Os custos extraídos pela liquidação podem incluir IRRF: confira as notas e corrija os resultados e o IRRF manualmente para evitar dedução dupla. Compra e venda do mesmo ativo no mesmo dia ou outros mercados bloqueiam a estimativa. Day trade, opções, BDRs, ETFs de renda fixa, eventos societários, juros, multa e vencimento não são calculados. O resultado não é uma DARF oficial e exige conferência, inclusive quanto a operações em outras corretoras e histórico completo; consulte a Receita Federal ou profissional habilitado.

A classificação sugere automaticamente ações, units e FIIs pelo catálogo público atual da brapi, sem enviar os ativos da carteira ao serviço. ETFs exigem confirmação manual, pois o catálogo não distingue seu regime tributário; ativos não encontrados também precisam ser classificados. As escolhas manuais ficam salvas no navegador e prevalecem sobre as sugestões. Confira as classificações, inclusive para tickers antigos; se a consulta falhar ou a página for aberta diretamente como arquivo, selecione os tipos manualmente.

Na tela de posições, use “Consultar cotações” para buscar manualmente os preços na brapi. Abra a carteira pela aplicação Flask (`http://localhost:5000/carteira/`); a consulta não funciona ao abrir o HTML diretamente como arquivo. A cotação, o horário e os cálculos ficam salvos neste navegador; consulte novamente para atualizar. Valor atual e resultado não realizado também são calculados quando a quantidade está cadastrada. A disponibilidade depende do plano da brapi.

Filtre as posições por trecho do ticker, tipo e resultado positivo ou negativo. Os totais ao final da tabela acompanham os filtros e incluem somente posições com cotação e quantidade informadas; resultados iguais a zero não entram nos filtros positivo ou negativo.

Clique no ticker de uma posição com cotação para abrir o simulador com o ativo e o preço preenchidos. Informe a quantidade da operação; a quantidade atual do ativo precisa estar cadastrada na carteira. A cotação usada pode ser antiga: confira seu horário antes de simular.

Para importar a carteira, use o arquivo `carteira.csv` na seção “Minha carteira”. O formato é separado por ponto e vírgula, usa vírgula decimal e aceita a coluna opcional `quantidade`. A importação mescla os dados: tickers já existentes têm o preço médio atualizado, e os demais ativos são preservados.

O cenário de recompra considera o preço informado por ação para recomprar as calls vendidas; o resultado é o prêmio recebido menos a recompra e os custos, com IR estimado sobre eventual lucro positivo. As ações permanecem na carteira e sua variação não é incluída nesse resultado. Os cálculos são aproximados. A alíquota de IR pode ser ajustada na tela, mas isso não substitui a verificação das regras tributárias aplicáveis à operação.

Para executar os testes da lógica de cálculo, use `npm test` com Node.js instalado.
