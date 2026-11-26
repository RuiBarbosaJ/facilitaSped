/**
 * Ponte entre o robô do facilitaSped e o portal gov.br (Cloudflare Worker).
 *
 * Desde 21/11/2026 o www.gov.br derruba as conexões vindas dos runners do
 * GitHub Actions. O robô (scripts/rede.ts) tenta sempre a conexão direta e,
 * quando ela cai, pede a mesma URL a este Worker, que a busca a partir da rede
 * da Cloudflare e devolve status, tipo e corpo como vieram.
 *
 *   GET https://<worker>/?url=<URL de destino>
 *   Authorization: Bearer <PONTE_TOKEN>
 *
 * Não é um proxy aberto: sem o token responde 401, e só repassa GET para os
 * prefixos abaixo, conferidos de novo a cada redirecionamento. Erros da própria
 * ponte saem com o cabeçalho X-Ponte-Erro, para o robô não confundi-los com uma
 * resposta do gov.br.
 *
 * Implantação: seção "Ponte para o gov.br" do README.
 */

const PREFIXOS_PERMITIDOS = [
  // Portal do SPED: páginas, REST API do Plone (/sped/++api++/) e downloads.
  'https://www.gov.br/sped/',
  // Nomenclatura NCM completa do Siscomex (responde com um 307 para ela mesma).
  'https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/',
];

const MAX_REDIRECIONAMENTOS = 5;

/**
 * new URL() resolve "../" e separa "usuário@" do host antes da comparação: o
 * prefixo é conferido contra o destino real, não contra o texto recebido.
 */
function destinoPermitido(endereco) {
  let url;
  try {
    url = new URL(endereco);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  return PREFIXOS_PERMITIDOS.some((prefixo) => url.href.startsWith(prefixo));
}

/**
 * Compara os resumos SHA-256 byte a byte, sem parar no primeiro diferente: o
 * tempo de resposta não revela quanto do token estava certo.
 */
async function tokenConfere(recebido, esperado) {
  const resumir = (texto) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  const [a, b] = await Promise.all([resumir(recebido), resumir(esperado)]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diferenca = 0;
  for (let i = 0; i < x.length; i++) diferenca |= x[i] ^ y[i];
  return diferenca === 0;
}

/** O código vai no cabeçalho (só ASCII); o detalhe, no corpo. */
function recusar(status, codigo, detalhe) {
  return new Response(`ponte: ${detalhe}\n`, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Ponte-Erro': codigo },
  });
}

const ponte = {
  async fetch(request, env) {
    if (request.method !== 'GET') return recusar(405, 'metodo', 'só aceita GET');
    if (!env.PONTE_TOKEN) {
      return recusar(500, 'configuracao', 'o segredo PONTE_TOKEN não está configurado no Worker');
    }
    const autorizacao = request.headers.get('Authorization') ?? '';
    if (!(await tokenConfere(autorizacao, `Bearer ${env.PONTE_TOKEN}`))) {
      return recusar(401, 'token', 'token ausente ou inválido');
    }

    let destino = new URL(request.url).searchParams.get('url') ?? '';
    for (let saltos = 0; saltos <= MAX_REDIRECIONAMENTOS; saltos++) {
      if (!destinoPermitido(destino)) return recusar(403, 'destino', `destino não permitido: ${destino}`);

      let resposta;
      try {
        resposta = await fetch(destino, {
          headers: {
            Accept: request.headers.get('Accept') ?? '*/*',
            'User-Agent': request.headers.get('User-Agent') ?? 'facilitaSped-ponte',
          },
          // Seguido à mão, para o próximo destino passar pela mesma lista.
          redirect: 'manual',
        });
      } catch (erro) {
        return recusar(502, 'conexao', `o destino não respondeu: ${erro.message}`);
      }

      const proximo = resposta.headers.get('Location');
      if (resposta.status >= 300 && resposta.status < 400 && proximo) {
        await resposta.body?.cancel();
        destino = new URL(proximo, destino).href;
        continue;
      }

      return new Response(resposta.body, {
        status: resposta.status,
        headers: { 'Content-Type': resposta.headers.get('Content-Type') ?? 'application/octet-stream' },
      });
    }
    return recusar(508, 'redirecionamentos', `mais de ${MAX_REDIRECIONAMENTOS} redirecionamentos`);
  },
};

export default ponte;
