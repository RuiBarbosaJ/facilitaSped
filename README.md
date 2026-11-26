# Facilita Sped

Consulta rápida das tabelas de códigos do **SPED EFD-Contribuições** (NCM, CST de PIS/COFINS, alíquotas, natureza da receita e vigência), atualizada automaticamente todos os dias a partir do portal da Receita Federal — e **auditoria do cadastro de produtos**, que confere o relatório de NCM do Alterdata contra essas mesmas tabelas.

## O problema

São duas dores no mesmo dia de trabalho, e o Facilita Sped resolve as duas.

### 1. Achar a regra — a consulta

Na **Escal Contabilidade**, os contadores consultavam as tabelas 4.3.x do EFD-Contribuições em planilhas de Excel pesadas, montadas à mão a partir dos arquivos publicados pela Receita. Toda vez que o governo atualizava uma tabela, as planilhas quebravam: fórmulas apontando para linhas que mudaram de lugar, versões diferentes circulando entre as pessoas, e ninguém sabendo qual era a atual.

A página inicial substitui essas planilhas por uma busca instantânea. Não há nada para manter na mão: um robô visita o portal do SPED todo dia de madrugada e, se alguma tabela mudou, a página é republicada sozinha.

### 2. Aplicar a regra no cadastro — a auditoria

Saber a regra não é o mesmo que saber se ela foi aplicada. Antes de fechar a apuração, alguém precisava abrir o relatório de NCM do Alterdata e conferir, item a item, se o código cadastrado ainda existe na nomenclatura vigente e se o CST de PIS/COFINS preenchido corresponde ao que a Receita concede àquele NCM. Em cadastro de milhares de produtos, essa conferência era feita por amostragem — ou simplesmente não era feita.

O erro custa nos dois sentidos: um CST de alíquota zero em produto tributado vira imposto não recolhido, com multa e juros na fiscalização; um CST tributado em produto de alíquota zero vira imposto pago à toa, todo mês, sem ninguém perceber. E há ainda o NCM que a Receita revogou e continua no cadastro, reprovando a escrituração.

A página [`/auditoria`](#auditoria-de-planilhas-alterdata) faz essa conferência de uma vez: recebe o relatório exportado do Alterdata, cruza cada linha com a nomenclatura NCM do Siscomex e com as tabelas do SPED, e devolve a planilha marcada — vermelho para NCM inválido, amarelo para CST ou natureza da receita divergentes do que a regra indica. O que levava uma tarde de amostragem passa a cobrir o cadastro inteiro em segundos, sem que nenhum dado do cliente saia do navegador.

## Como funciona

```text
06:00 UTC (03:00 em Brasília), todo dia
        │
        ▼
GitHub Actions ──► scripts/sync-tabelas.ts
                        │
                        ├─ lista os arquivos pela REST API do portal gov.br/sped
                        │  (Puppeteer de reserva; ponte na Cloudflare se o gov.br recusar o runner)
                        ├─ baixa cada tabela (.doc / .docx) com fetch nativo
                        ├─ converte os documentos do Word em linhas e colunas
                        └─ grava public/data/tabelas-sped.json
                        │
        ┌───────────────┘
        ▼
mudou alguma coisa?  ──não──► fim (nenhum commit)
        │ sim
        ▼
commit + push na main ──► Vercel faz o deploy ──► página atualizada
```

A aplicação não tem banco de dados nem backend em produção. Os dados são um único arquivo JSON estático servido junto com o site, e a busca roda inteira no navegador com [Fuse.js](https://www.fusejs.io/). Custo de operação: zero.

### Como os arquivos são descobertos

O portal [gov.br/sped](https://www.gov.br/sped/pt-br/assuntos/escrituracoes-digitais/efd-contribuicoes/tabelas-de-codigos/) é uma aplicação Plone/Volto renderizada no cliente. O HTML que o servidor entrega tem menos de 800 caracteres de texto; a lista de arquivos é montada pelo JavaScript a partir da REST API do Plone (`/sped/++api++/...`). Um `fetch` da página (ou axios + cheerio) enxerga só o esqueleto e não encontra link nenhum.

O robô lê essa REST API direto: são as mesmas URLs, na mesma ordem em que a página as mostra, sem navegador. O título também vem limpo, ao contrário do texto do link, que traz "Criado há 6 meses" colado ao título. Era daí que vinham versões como `1.37C` na tela. Se a API não responder, o robô cai para o Puppeteer (navegador headless), que renderiza a página como uma pessoa veria.

### O que entra no JSON

O portal publica as tabelas como documentos do Word (`.doc`/`.docx`) e algumas planilhas (`.xls`). O robô lê os documentos do Word com [word-extractor](https://www.npmjs.com/package/word-extractor) — JavaScript puro, sem depender de LibreOffice ou antiword no servidor.

| Tabela | Conteúdo | No JSON |
| --- | --- | --- |
| 4.3.3 | CST de PIS/Pasep | ✅ |
| 4.3.8, 4.3.18 | Códigos de ajuste | ✅ |
| 4.3.9 | Alíquotas de créditos presumidos | ✅ |
| 4.3.10, 4.3.11, 4.3.17 | Alíquotas diferenciadas, monofásicas e por unidade | ✅ (com alíquota) |
| 4.3.12 | Substituição tributária (CST 05) | ✅ |
| 4.3.13 | Alíquota zero (CST 06) | ✅ |
| 4.3.14, 4.3.15, 4.3.16 | Isenção, sem incidência, suspensão (CST 07/08/09) | ✅ |
| 4.3.4 | CST de COFINS | ❌ idêntica à 4.3.3 (deduplicada) |
| 4.3.5, 4.3.6, 4.3.7 | Contribuição apurada, tipo de crédito, base de cálculo | ✅ só as linhas com vigência; sem CST, aparecem em "Todos os CSTs" |
| 5.1.2 | Códigos de detalhamento da CPRB | ❌ só código + descrição |
| CFOP, Dacon, 5.1.1 | Planilhas `.xls` | ❌ sem colunas de NCM/CST |

Quando a coluna NCM da tabela está vazia, o robô lê os códigos citados na própria descrição da regra ("classificados na posição 38.08", "Capítulo 31, exceto…") e marca esses registros com `origem: "descricao"`. O texto é cortado antes das exceções e antes de virar descrição de quem compra ou do que o produto vira depois — "Venda de máquinas da posição 84.39, utilizadas na fabricação de papéis destinados à impressão de jornais" é regra da **máquina**, não do papel. Faixas ("10.01 a 10.08") são expandidas e capítulos viram códigos de 2 dígitos.

O script lista, a cada execução, cada arquivo que ficou de fora e o motivo.

Cada registro segue a interface [`RegraTabelaSped`](src/tipos/tabelas-receita.ts):

```ts
interface RegraTabelaSped {
  ncm: string;              // "27101259" — ou vazio quando a regra não cita NCM
  descricao: string;
  cst: string;              // "06"
  aliquota: string;         // "5.08" (PIS) — vazio quando a tabela não traz alíquota
  natureza_receita?: string; // "101"
  data_inicio?: string;     // "01/2011" ou "08/03/2013"
  data_fim?: string;        // ausente = regra ainda vigente
  tabela?: string;          // "4.3.13" — tabela de origem no portal
}
```

Quando uma célula do documento cita vários NCMs ("0713.33.19, 0713.33.29 e 1106.20"), cada um vira um registro próprio, para que a busca por qualquer deles encontre a regra.

Na tela esses registros voltam a aparecer como **uma linha só**, com os NCMs lado a lado — o agrupamento acontece depois da busca, então o índice continua enxergando cada NCM separadamente e nenhuma consulta deixa de encontrar o que encontrava. Regras que abrangem muitos NCMs mostram os seis primeiros e um "+N" que expande. Clicar em qualquer código — NCM, CST ou natureza da receita — copia aquele código.

## A consulta

A tela abre no **CST 06** (alíquota zero), que é o que a equipe usa no dia a dia; a lista ao lado da tabela troca para qualquer outro CST publicado, ou para todos, e mostra quantas regras a busca encontra em cada um — quando o recorte escolhido não tem resultado, a tela diz onde há.

Para cada código de natureza da receita, só a **vigência mais recente** é exibida. Quando a Receita altera uma regra, o portal acrescenta uma linha nova com o mesmo código e outro período sem apagar a anterior — a consulta mostra a última versão, mesmo que já encerrada, porque é a informação mais atual sobre aquele código. A coluna Vigência deixa claro se a regra ainda vale.

A busca filtra por **NCM ou descrição**; CST e natureza da receita aparecem na tabela, mas não são pesquisáveis. O NCM pode ir como está na nota, com ou sem pontos (`1006.40.00`): as regras que citam o próprio código, a posição ou o capítulo que o abrangem vêm na frente do resultado da busca por texto, que continua inteiro atrás delas. A busca por texto ignora acento ("acucar" acha "açúcar").

A tela mostra **quando os dados foram atualizados pela última vez**, no horário de Brasília. O carimbo vive em `public/data/sync-meta.json` e só é reescrito quando a Receita de fato publica algo novo — se ficasse dentro do arquivo de dados, o robô geraria um commit e um deploy por dia mesmo sem nenhuma mudança.

A interface tem tema **claro, escuro ou "seguir o sistema"**. A escolha fica no navegador e é aplicada por um script inline antes da primeira pintura, então não há piscada de tema errado ao carregar. Todas as combinações de cor foram auditadas contra a WCAG 2.1 (texto acima de 4.5:1, elementos de interface acima de 3:1) nos dois temas.

## Auditoria de planilhas (Alterdata)

A página `/auditoria` recebe, por arrastar e soltar, o relatório padrão de NCM exportado do Alterdata (`.xls` ou `.xlsx`, colunas `Nome Produto`, `Classificação`, `Natureza da Receita de PIS`, `CST PIS` e `CST COFINS`) e cruza cada linha com duas bases, inteiramente no navegador:

- a **nomenclatura NCM completa** do Portal Único Siscomex (`public/data/ncm.json`, ~10,5 mil códigos de 8 dígitos com vigência), para dizer se o código existe ou foi revogado;
- as **tabelas 4.3.x do SPED**, para dizer se o NCM tem benefício (alíquota zero, monofásico, substituição tributária, isenção, sem incidência, suspensão) e qual CST e natureza da receita a regra indica.

Cada linha sai como:

| Situação | Quando | Cobra CST/natureza? |
| --- | --- | --- |
| **Alíquota zero / monofásico / …** | o NCM está numa tabela de benefício com regra vigente | sim — divergência vira linha amarela |
| **Possível benefício — conferir** | a regra só cita o capítulo inteiro no texto, ou vale para um Ex tarifário | não; pede conferência manual |
| **Tributado** | NCM válido sem benefício vigente (se o benefício acabou, a data aparece) | CST de benefício indevido vira amarelo |
| **NCM inválido** | código inexistente, revogado ou fora do formato de 8 dígitos | linha vermelha |

O resultado exporta para `.xlsx` com todas as colunas originais mais a auditoria, e há um modelo em branco para download.

A busca da regra vai do código completo até o capítulo e **pára no primeiro nível que tenha regra vigente hoje** — uma regra específica já encerrada não pode esconder uma genérica em vigor. É o que faz medicamentos (`3004.90.99`) e óleo diesel (`2710.19.21`) aparecerem como monofásicos, e não como tributados: a alíquota zero deles acabou, mas a regra monofásica da posição continua valendo. Quando a mesma regra admite mais de uma natureza da receita, qualquer uma delas é aceita.

Detalhes que fazem diferença na prática:

- A coluna `Classificação` aceita `0709.60.00`, `07096000` ou o número `7096000` (o Excel derruba o zero à esquerda; ele é recomposto).
- O cabeçalho é procurado na planilha inteira — relatórios de ERP trazem título e período antes dele. Linhas vazias, "Total", "Subtotal", "Grupo:" e "Quantidade" são ignoradas. Se a primeira aba não tiver o cabeçalho, as demais são tentadas.
- CST e natureza preenchidos com `0` contam como não informados; um `.xls` que não seja mesmo Excel (CSV renomeado) é recusado com mensagem própria, assim como arquivo vazio ou protegido por senha.
- As regras do SPED citam posições de 4 a 8 dígitos e capítulos inteiros ("Capítulo 31"); um NCM casa com a regra mais específica cujo código seja prefixo dele. Regras com "exceto" na descrição geram um aviso para conferência manual — as exceções não são interpretadas automaticamente.
- O `xlsx` (SheetJS) é carregado sob demanda, só nessa página, a partir do tarball oficial `cdn.sheetjs.com` — a versão do npm está parada em 0.18.5 com vulnerabilidades conhecidas.

## Stack

- **Frontend:** Next.js 16 (App Router), React 19, Tailwind CSS 4, TypeScript estrito
- **Busca:** Fuse.js no cliente
- **Planilhas:** SheetJS (`xlsx` 0.20, tarball oficial), lido e escrito no navegador
- **Robô de coleta:** Node.js, Puppeteer, word-extractor, adm-zip, `fs`/`readline`
- **Automação:** GitHub Actions (cron diário)
- **Hospedagem:** Vercel

## Rodando localmente

Requisitos: Node.js 22 ou superior (o Puppeteer 25 exige `>= 22.12`).

```bash
npm ci          # instala as dependências e baixa o Chrome do Puppeteer
npm run dev     # sobe a interface em http://localhost:3000
```

Para regenerar os dados a partir do portal:

```bash
npm run sync    # roda scripts/sync-tabelas.ts e reescreve public/data/tabelas-sped.json
```

A execução leva menos de um minuto e imprime, tabela por tabela, quantos registros foram extraídos. A saída é determinística: rodar duas vezes sem que a Receita tenha mudado nada produz o mesmo arquivo, byte a byte.

Outros comandos:

```bash
npm run build   # build de produção
npm run lint    # ESLint
npx tsc --noEmit
```

## Estrutura

Cada área de produto é uma pasta de primeiro nível em `src/`, com a interface
dentro de `ui/`. `src/regras/` guarda a norma — o que a legislação exige —,
separada de `src/<área>/`, que é como a ferramenta lê e mostra.

```text
.github/workflows/sync-sped.yml   cron diário: sync → diff → commit → push
scripts/sync-tabelas.ts           robô de coleta e parsing
scripts/rede.ts                   conexão direta e, se o gov.br recusar, a ponte
ponte/worker.js                   ponte para o gov.br (Cloudflare Worker)
scripts/testes/                   suíte do Node (npm run teste)

public/data/tabelas-sped.json     tabelas 4.3.x da Receita (gerado; commitado)
public/data/ncm.json              nomenclatura NCM do Siscomex (gerado)
public/data/sync-meta.json        carimbo da última conferência (gerado)

src/app/page.tsx                  consulta de NCM/CST
src/app/pis-cofins/               auditoria de planilhas do Alterdata
src/app/icms-ipi/                 auditoria do arquivo SPED .txt

src/consulta/                     busca nas tabelas: Fuse.js, agrupamento, colunas, ui/
src/pis-cofins/                   leiaute da planilha, cruzamento com o SPED, correção, ui/
  planilha.ts                     SheetJS sob demanda: ler .xls/.xlsx, gerar .xlsx
src/icms-ipi/                     leitura do SPED dentro do navegador
  leitura/                        Web Worker: streaming, encoding, hash, parser
  leiaute/                        índices e domínios dos registros
  regravacao/                     devolve o arquivo byte a byte
  auditoria/                      motor e regras em produção hoje
  ui/

src/regras/                       a norma, separada do mecanismo
  nucleo/                         contratos, acesso e motor (ainda não ligado)
  icms-ipi/                       dicionário EFD ICMS/IPI, validações, tabelas
  pis-cofins/                     esqueleto

src/componentes/                  compartilhados pelas três áreas
src/ganchos/                      hooks compartilhados
src/comum/                        datas, filtros de coluna
src/tipos/tabelas-receita.ts      interface RegraTabelaSped
```

## A automação em detalhe

O workflow [`sync-sped.yml`](.github/workflows/sync-sped.yml):

1. Faz checkout e instala as dependências com Node 22.
2. Restaura o Chrome do Puppeteer do cache do Actions (evita baixar ~170 MB a cada run). Ele só é aberto se a REST API do portal falhar.
3. Executa `scripts/sync-tabelas.ts`, que também baixa a nomenclatura NCM do Siscomex (falha ali não derruba o run: a versão anterior fica). Se o gov.br recusar a conexão do runner, o robô segue pela [ponte](#ponte-para-o-govbr).
4. Se algo em `public/data/` mudou, faz commit como `github-actions[bot]` e push na `main`. Sem mudança, não há commit — e o carimbo de atualização só é reescrito quando os dados mudam, então não há commit diário.

Salvaguardas do robô:

- **Insiste antes de desistir.** A REST API do Plone vem primeiro, com até 3 tentativas por página. Se ela falhar, o Puppeteer abre as páginas e recarrega cada seção até 3 vezes antes de desistir dela.
- **Nunca publica base vazia ou parcial.** Se um arquivo falhar no download, ele é pulado — mas se isso encolher a base para menos de 80% da anterior, o script aborta sem tocar no JSON. Instabilidade do portal não vira dado errado no ar.
- **Chrome sempre fechado.** O navegador é encerrado no `finally`, mesmo em erro, para não deixar o runner do Actions pendurado.
- **Pacote consolidado tem prioridade.** Se a Receita voltar a publicar as tabelas em `.zip`/`.txt` delimitado por `|`, o robô passa a usá-lo automaticamente.
- **Falha que se explica.** No Actions, o motivo de uma falha e o uso da ponte viram anotações no resumo do run e no e-mail de aviso, em vez de só "exit code 1".

### Ponte para o gov.br

Desde 21/11/2026 o `www.gov.br` aceita a conexão dos runners do GitHub Actions e a derruba cerca de 10 s depois (`ECONNRESET`). Da rede brasileira de quem desenvolve, tudo funciona. O bloqueio é por rede, não por país: do exterior, a maioria das origens recebe a página normalmente.

O robô tenta sempre a conexão direta primeiro. Quando ela cai, repete o pedido por uma ponte — um Cloudflare Worker ([`ponte/worker.js`](ponte/worker.js)) que busca a URL a partir da rede da Cloudflare — e manda o resto da execução por ela. Se o bloqueio acabar, a ponte deixa de ser usada sem ninguém mexer em nada; enquanto for necessária, cada run mostra um aviso dizendo isso.

A ponte só repassa `GET`, só para o portal do SPED e para a nomenclatura do Siscomex, e exige um token: não é um proxy aberto.

Para implantar (o plano gratuito da Cloudflare basta):

1. Gere um token: `openssl rand -hex 32`.
2. Na Cloudflare, em **Workers & Pages → Create → Worker**, crie o Worker e troque o código pelo conteúdo de `ponte/worker.js`. Em **Settings → Variables and Secrets**, crie o segredo `PONTE_TOKEN` com o token. Pela linha de comando: `cd ponte && npx wrangler deploy && npx wrangler secret put PONTE_TOKEN`.
3. No GitHub, em **Settings → Secrets and variables → Actions**, crie o segredo `PONTE_TOKEN` (o mesmo token) e a variável `PONTE_URL` (o endereço `https://….workers.dev` do Worker).
4. Rode o workflow à mão (**Actions → Sync Sped Data → Run workflow**). No resumo do run deve aparecer o aviso de que a conexão direta com `www.gov.br` falhou e a execução seguiu pela ponte.

## Limitações conhecidas

- **NCMs com 4, 6 ou 8 dígitos.** O portal referencia posições (`02.01`) e capítulos inteiros, não só códigos completos. O JSON preserva isso, e a consulta casa um pelo outro na hora da busca: `27101259` encontra a regra registrada como `2710`.
- **Alíquota é só a de PIS, e só quando é percentual.** As tabelas 4.3.10 e 4.3.17 trazem PIS e COFINS separados; a interface guarda um campo. A 4.3.11 (CST 03) publica alíquotas em R$ por unidade de medida, que não cabem na coluna "%" — ficam de fora.
- **Datas só com o separador normalizado.** `01/2011` e `08/03/2013` são mantidas como publicadas (`15/12/2011 *` e `01042026` viram `15/12/2011` e `01/04/2026`); o robô não reescreve dia e mês, para não arriscar invertê-los.
- **A NCM do Siscomex aceita 3 downloads por hora por IP.** Rodar `npm run sync` mais vezes que isso faz a NCM responder `HTTP 422`; o robô mantém a versão anterior e segue. O robô do Actions baixa uma vez por dia.
- **Tabela 4.3.11 (CST 03) é a mais irregular do portal.** Muda de leiaute no meio do documento e usa subitens numéricos; os registros dela são os menos confiáveis do JSON.
- **Deploy automático na Vercel.** Em contas Hobby, a Vercel só dispara deploy para commits do dono da conta. Se o commit do `github-actions[bot]` não gerar deploy, a alternativa é acionar um [Deploy Hook](https://vercel.com/docs/deploy-hooks) da Vercel ao final do workflow.

## Desenvolvedor

**Rui Barbosa** — [(99) 99172-2391](https://wa.me/5599991722391)

Projeto criado para a equipe fiscal e contábil da Escal Contabilidade.
