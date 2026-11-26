/**
 * Acesso à rede do robô: conexão direta e, quando o servidor a derruba, a ponte.
 *
 * Desde 21/11/2026 o www.gov.br aceita a conexão TCP dos runners do GitHub
 * Actions e a derruba cerca de 10 s depois (ECONNRESET), enquanto da rede
 * brasileira de quem desenvolve tudo funciona. A ponte (ponte/worker.js, um
 * Cloudflare Worker) busca a URL a partir de outra rede e devolve a resposta
 * como veio.
 *
 * A conexão direta é sempre tentada primeiro: se o bloqueio cair, o robô
 * dispensa a ponte sozinho. Depois da primeira queda num host, o resto da
 * execução vai direto pela ponte, porque cada tentativa direta custa ~10 s.
 */

export interface OpcoesRede {
  /** Endereço do Worker (ex.: https://ponte-govbr.<conta>.workers.dev). */
  ponteUrl?: string;
  /** Segredo compartilhado com o Worker, enviado como `Authorization: Bearer`. */
  ponteToken?: string;
  /** Chamado uma vez por host, quando ele passa a ir pela ponte. */
  aviso?: (mensagem: string) => void;
  /** Substituível nos testes. */
  fetch?: typeof fetch;
}

export interface Rede {
  buscar(url: string, init?: RequestInit): Promise<Response>;
}

/**
 * O fetch nativo só lança em falha de rede (conexão recusada, derrubada,
 * DNS); uma resposta HTTP de erro chega como Response e não aciona a ponte.
 */
export function ehFalhaDeConexao(erro: unknown): boolean {
  return erro instanceof TypeError || (erro instanceof Error && erro.name === 'TimeoutError');
}

/** "fetch failed" não diz nada; o motivo de verdade está em `cause`. */
export function descreverFalha(erro: unknown): string {
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  const causa = (erro as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  const detalhe = typeof causa?.code === 'string' ? causa.code : typeof causa?.message === 'string' ? causa.message : '';
  return detalhe ? `${mensagem}: ${detalhe}` : mensagem;
}

export function criarRede(opcoes: OpcoesRede = {}): Rede {
  const buscarDireto = opcoes.fetch ?? fetch;
  const ponteUrl = opcoes.ponteUrl?.trim() || undefined;
  const ponteToken = opcoes.ponteToken?.trim() || undefined;

  // Configuração pela metade só apareceria no dia em que a ponte fosse
  // necessária — e aí como um 401 sem explicação. Melhor falhar de saída.
  if (ponteUrl && !ponteToken) {
    throw new Error('PONTE_URL foi configurada sem PONTE_TOKEN; a ponte recusaria todos os pedidos.');
  }
  if (ponteUrl && !URL.canParse(ponteUrl)) {
    throw new Error(`PONTE_URL não é uma URL válida: ${ponteUrl}`);
  }

  const hostsPelaPonte = new Set<string>();

  async function pelaPonte(url: string, init?: RequestInit): Promise<Response> {
    const endereco = new URL(ponteUrl!);
    endereco.searchParams.set('url', url);
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${ponteToken}`);

    let resposta: Response;
    try {
      resposta = await buscarDireto(endereco, { ...init, headers });
    } catch (erro) {
      throw new Error(`nem a conexão direta nem a ponte responderam: ${descreverFalha(erro)}`);
    }

    // Erros da própria ponte vêm marcados. Sem a marca, um 401 por token
    // errado passaria por resposta do gov.br e o diagnóstico iria longe.
    const recusa = resposta.headers.get('X-Ponte-Erro');
    if (recusa) {
      const detalhe = (await resposta.text()).trim();
      throw new Error(`a ponte recusou o pedido (HTTP ${resposta.status}, ${recusa}): ${detalhe}`);
    }
    return resposta;
  }

  return {
    async buscar(url, init) {
      const host = new URL(url).host;
      if (ponteUrl && hostsPelaPonte.has(host)) return pelaPonte(url, init);

      try {
        return await buscarDireto(url, init);
      } catch (erro) {
        if (!ponteUrl || !ehFalhaDeConexao(erro)) throw erro;
        hostsPelaPonte.add(host);
        opcoes.aviso?.(
          `A conexão direta com ${host} falhou (${descreverFalha(erro)}); o resto da execução segue pela ponte.`
        );
        return pelaPonte(url, init);
      }
    },
  };
}
