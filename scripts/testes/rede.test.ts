/**
 * Teste do acesso à rede do robô (scripts/rede.ts).
 *
 * Desde 21/11/2026 o www.gov.br derruba as conexões dos runners do GitHub, e o
 * robô só chega às tabelas pela ponte. Três coisas não podem falhar em
 * silêncio: a ponte entra quando a conexão cai (e só então), o token vai junto,
 * e uma recusa da própria ponte não se passa por resposta do gov.br.
 *
 * Rode com `npm run teste`.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { criarRede, descreverFalha } from "../rede";

const PONTE = "https://ponte-govbr.exemplo.workers.dev/";
const ARQUIVO = "https://www.gov.br/sped/pt-br/tabelas/tabela-4-3-13/@@download/file";
const NCM = "https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/download/json";

/** O que o fetch do Node lança quando o servidor derruba a conexão. */
function conexaoDerrubada(): TypeError {
  return Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
}

/** fetch falso: anota cada chamada e responde conforme o roteiro. */
function fetchFalso(roteiro: (url: string) => Response | Error) {
  const chamadas: { url: string; init?: RequestInit }[] = [];
  const buscar = async (entrada: string | URL | Request, init?: RequestInit) => {
    const url = entrada instanceof Request ? entrada.url : String(entrada);
    chamadas.push({ url, init });
    const resultado = roteiro(url);
    if (resultado instanceof Error) throw resultado;
    return resultado;
  };
  return { fetch: buscar as typeof fetch, chamadas };
}

/** O gov.br derruba tudo; a ponte responde "ok". */
const govBrBloqueado = (url: string) =>
  url.startsWith(PONTE) ? new Response("ok") : conexaoDerrubada();

test("sem ponte configurada, a queda da conexão chega intacta a quem chamou", async () => {
  const { fetch } = fetchFalso(govBrBloqueado);
  const rede = criarRede({ fetch });
  await assert.rejects(rede.buscar(ARQUIVO), { name: "TypeError", message: "fetch failed" });
});

test("com a conexão direta funcionando, a ponte nem é chamada", async () => {
  const { fetch, chamadas } = fetchFalso(() => new Response("direto"));
  const rede = criarRede({ ponteUrl: PONTE, ponteToken: "segredo", fetch });

  assert.equal(await (await rede.buscar(ARQUIVO)).text(), "direto");
  assert.deepEqual(
    chamadas.map((c) => c.url),
    [ARQUIVO]
  );
});

test("conexão derrubada: o pedido é repetido pela ponte, com o token e os cabeçalhos", async () => {
  const { fetch, chamadas } = fetchFalso(govBrBloqueado);
  const rede = criarRede({ ponteUrl: PONTE, ponteToken: "segredo", fetch });

  const resposta = await rede.buscar(ARQUIVO, { headers: { Accept: "application/json" } });

  assert.equal(await resposta.text(), "ok");
  assert.equal(chamadas.length, 2, "uma tentativa direta e uma pela ponte");
  const pelaPonte = new URL(chamadas[1].url);
  assert.equal(pelaPonte.origin + pelaPonte.pathname, PONTE);
  assert.equal(pelaPonte.searchParams.get("url"), ARQUIVO, "a ponte recebe a URL original, inteira");
  const cabecalhos = new Headers(chamadas[1].init?.headers);
  assert.equal(cabecalhos.get("authorization"), "Bearer segredo");
  assert.equal(cabecalhos.get("accept"), "application/json", "o Accept do pedido original segue junto");
});

test("depois da primeira queda, o mesmo host vai direto para a ponte; outro host ainda tenta direto", async () => {
  /*
   * Cada tentativa direta contra o bloqueio custa ~10 s. Repetir isso para os
   * 22 arquivos somaria quase 4 minutos de espera por nada.
   */
  const { fetch, chamadas } = fetchFalso(govBrBloqueado);
  const rede = criarRede({ ponteUrl: PONTE, ponteToken: "segredo", fetch });

  await rede.buscar(ARQUIVO);
  await rede.buscar(ARQUIVO.replace("4-3-13", "4-3-10"));
  await rede.buscar(NCM);

  const diretas = chamadas.filter((c) => !c.url.startsWith(PONTE)).map((c) => new URL(c.url).host);
  assert.deepEqual(diretas, ["www.gov.br", "portalunico.siscomex.gov.br"]);
});

test("o aviso sai uma vez por host e diz o motivo da queda", async () => {
  const avisos: string[] = [];
  const { fetch } = fetchFalso(govBrBloqueado);
  const rede = criarRede({ ponteUrl: PONTE, ponteToken: "segredo", fetch, aviso: (m) => avisos.push(m) });

  await rede.buscar(ARQUIVO);
  await rede.buscar(ARQUIVO);

  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /www\.gov\.br/);
  assert.match(avisos[0], /ECONNRESET/);
});

test("erro HTTP do gov.br não aciona a ponte: o servidor respondeu", async () => {
  const { fetch, chamadas } = fetchFalso(() => new Response("não achei", { status: 404 }));
  const rede = criarRede({ ponteUrl: PONTE, ponteToken: "segredo", fetch });

  assert.equal((await rede.buscar(ARQUIVO)).status, 404);
  assert.equal(chamadas.length, 1);
});

test("recusa da própria ponte vira erro explícito, não resposta do gov.br", async () => {
  /*
   * Um token trocado faria a ponte responder 401. Devolvido como Response, isso
   * apareceria no log como "HTTP 401 ao baixar ...gov.br..." e mandaria quem
   * investiga procurar o problema no portal.
   */
  const { fetch } = fetchFalso((url) =>
    url.startsWith(PONTE)
      ? new Response("ponte: token ausente ou inválido\n", { status: 401, headers: { "X-Ponte-Erro": "token" } })
      : conexaoDerrubada()
  );
  const rede = criarRede({ ponteUrl: PONTE, ponteToken: "errado", fetch });

  await assert.rejects(rede.buscar(ARQUIVO), /a ponte recusou o pedido \(HTTP 401, token\): ponte: token ausente/);
});

test("se nem a ponte responder, o erro diz que os dois caminhos falharam", async () => {
  const { fetch } = fetchFalso(() => conexaoDerrubada());
  const rede = criarRede({ ponteUrl: PONTE, ponteToken: "segredo", fetch });

  await assert.rejects(rede.buscar(ARQUIVO), /nem a conexão direta nem a ponte responderam: fetch failed: ECONNRESET/);
});

test("PONTE_URL sem PONTE_TOKEN é erro de configuração logo na partida", () => {
  assert.throws(() => criarRede({ ponteUrl: PONTE }), /PONTE_URL foi configurada sem PONTE_TOKEN/);
  assert.throws(() => criarRede({ ponteUrl: "ponte sem protocolo", ponteToken: "x" }), /não é uma URL válida/);
});

test("variáveis vazias valem como não configuradas", async () => {
  /*
   * No Actions, `${{ secrets.X }}` de um segredo inexistente vira string vazia,
   * não undefined. Isso não pode ser lido como "ponte configurada".
   */
  const { fetch } = fetchFalso(govBrBloqueado);
  const rede = criarRede({ ponteUrl: "", ponteToken: "", fetch });
  await assert.rejects(rede.buscar(ARQUIVO), { message: "fetch failed" });
});

test("descreverFalha traz o código que o 'fetch failed' esconde", () => {
  assert.equal(descreverFalha(conexaoDerrubada()), "fetch failed: ECONNRESET");
  assert.equal(descreverFalha(new Error("simples")), "simples");
});
