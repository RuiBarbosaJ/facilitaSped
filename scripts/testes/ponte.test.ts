/**
 * Teste da ponte para o gov.br (ponte/worker.js, um Cloudflare Worker).
 *
 * A ponte fica exposta na internet: o que ela recusa importa tanto quanto o que
 * ela repassa. Sem o token não busca nada; fora do portal do SPED e da NCM
 * também não, nem quando o destino chega por redirecionamento.
 *
 * Rode com `npm run teste`.
 */
import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";

import ponte from "../../ponte/worker.js";

const TOKEN = "segredo-de-teste";
const ENV = { PONTE_TOKEN: TOKEN };
const ARQUIVO = "https://www.gov.br/sped/pt-br/tabelas/tabela-4-3-13/@@download/file";

/** Pedido do robô à ponte, como scripts/rede.ts monta. */
function pedido(destino: string, init: RequestInit & { token?: string | null } = {}): Request {
  const { token = TOKEN, ...resto } = init;
  const headers = new Headers(resto.headers);
  if (token !== null) headers.set("Authorization", `Bearer ${token}`);
  return new Request(`https://ponte-govbr.exemplo.workers.dev/?url=${encodeURIComponent(destino)}`, {
    ...resto,
    headers,
  });
}

/** Substitui o fetch global (o que o Worker usa para buscar o destino). */
function destinoResponde(...respostas: (Response | Error)[]) {
  const fila = [...respostas];
  return mock.method(globalThis, "fetch", async () => {
    const proxima = fila.shift();
    if (!proxima) throw new Error("fetch chamado mais vezes que o previsto");
    if (proxima instanceof Error) throw proxima;
    return proxima;
  });
}

afterEach(() => mock.restoreAll());

test("sem o token certo, nada é buscado", async () => {
  const destino = destinoResponde();
  for (const token of [null, "errado", `${TOKEN}x`, ""]) {
    const resposta = await ponte.fetch(pedido(ARQUIVO, { token }), ENV);
    assert.equal(resposta.status, 401, `token ${JSON.stringify(token)}`);
    assert.equal(resposta.headers.get("X-Ponte-Erro"), "token");
  }
  assert.equal(destino.mock.callCount(), 0);
});

test("só aceita GET", async () => {
  const destino = destinoResponde();
  const resposta = await ponte.fetch(pedido(ARQUIVO, { method: "POST", body: "x" }), ENV);
  assert.equal(resposta.status, 405);
  assert.equal(destino.mock.callCount(), 0);
});

test("sem o segredo configurado no Worker, recusa tudo", async () => {
  const resposta = await ponte.fetch(pedido(ARQUIVO), {});
  assert.equal(resposta.status, 500);
  assert.equal(resposta.headers.get("X-Ponte-Erro"), "configuracao");
});

test("destinos fora do SPED e da NCM são recusados, inclusive os disfarçados", async () => {
  const destino = destinoResponde();
  const proibidos = [
    "https://exemplo.com/",
    "https://www.gov.br/receitafederal/pt-br",
    "http://www.gov.br/sped/pt-br/", // sem TLS
    "https://www.gov.br/sped/../receitafederal/", // "../" sai do prefixo depois de resolvido
    "https://usuario:senha@www.gov.br/sped/pt-br/",
    "https://www.gov.br.exemplo.com/sped/",
    "https://www.gov.br@exemplo.com/sped/",
    "https://portalunico.siscomex.gov.br/outra-api/",
    "não é URL",
    "",
  ];
  for (const url of proibidos) {
    const resposta = await ponte.fetch(pedido(url), ENV);
    assert.equal(resposta.status, 403, url);
    assert.equal(resposta.headers.get("X-Ponte-Erro"), "destino", url);
  }
  assert.equal(destino.mock.callCount(), 0);
});

test("repassa status, tipo e corpo do destino, sem marca de erro da ponte", async () => {
  const destino = destinoResponde(
    new Response("conteúdo do .doc", { status: 200, headers: { "Content-Type": "application/msword" } })
  );
  const resposta = await ponte.fetch(
    pedido(ARQUIVO, { headers: { Accept: "application/json", "User-Agent": "robo-teste" } }),
    ENV
  );

  assert.equal(resposta.status, 200);
  assert.equal(resposta.headers.get("Content-Type"), "application/msword");
  assert.equal(resposta.headers.get("X-Ponte-Erro"), null);
  assert.equal(await resposta.text(), "conteúdo do .doc");

  const [url, init] = destino.mock.calls[0].arguments as [string, RequestInit];
  assert.equal(url, ARQUIVO);
  assert.equal(init.redirect, "manual", "redirecionamento seguido à mão, para passar pela lista");
  const cabecalhos = new Headers(init.headers);
  assert.equal(cabecalhos.get("accept"), "application/json");
  assert.equal(cabecalhos.get("user-agent"), "robo-teste");
  assert.equal(cabecalhos.get("authorization"), null, "o token da ponte não vaza para o gov.br");
});

test("erro HTTP do gov.br passa como veio: é resposta do destino, não da ponte", async () => {
  destinoResponde(new Response("não encontrado", { status: 404 }));
  const resposta = await ponte.fetch(pedido(ARQUIVO), ENV);
  assert.equal(resposta.status, 404);
  assert.equal(resposta.headers.get("X-Ponte-Erro"), null);
});

test("segue o redirecionamento do Siscomex, que aponta para ele mesmo", async () => {
  const ncm = "https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/download/json";
  const destino = destinoResponde(
    new Response(null, { status: 307, headers: { Location: `${ncm}?perfil=PUBLICO` } }),
    new Response('{"Nomenclaturas":[]}', { status: 200, headers: { "Content-Type": "application/json" } })
  );
  const resposta = await ponte.fetch(pedido(ncm), ENV);

  assert.equal(resposta.status, 200);
  assert.equal(await resposta.text(), '{"Nomenclaturas":[]}');
  assert.equal(destino.mock.calls[1].arguments[0], `${ncm}?perfil=PUBLICO`);
});

test("redirecionamento para fora da lista é recusado antes de ser seguido", async () => {
  const destino = destinoResponde(
    new Response(null, { status: 302, headers: { Location: "https://exemplo.com/roubar" } })
  );
  const resposta = await ponte.fetch(pedido(ARQUIVO), ENV);

  assert.equal(resposta.status, 403);
  assert.equal(destino.mock.callCount(), 1, "o destino de fora nunca é buscado");
});

test("redirecionamento em laço termina em erro, não em loop", async () => {
  const laco = Array.from(
    { length: 10 },
    () => new Response(null, { status: 302, headers: { Location: ARQUIVO } })
  );
  destinoResponde(...laco);
  const resposta = await ponte.fetch(pedido(ARQUIVO), ENV);
  assert.equal(resposta.status, 508);
  assert.equal(resposta.headers.get("X-Ponte-Erro"), "redirecionamentos");
});

test("destino que não responde vira 502 marcado como erro da ponte", async () => {
  destinoResponde(new TypeError("Network connection lost."));
  const resposta = await ponte.fetch(pedido(ARQUIVO), ENV);
  assert.equal(resposta.status, 502);
  assert.equal(resposta.headers.get("X-Ponte-Erro"), "conexao");
  assert.match(await resposta.text(), /Network connection lost/);
});
