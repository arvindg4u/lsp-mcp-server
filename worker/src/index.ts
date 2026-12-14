/**
 * Cloudflare Worker: front door for the LSP-MCP Container.
 *
 * A Worker cannot spawn language servers, so it proxies MCP Streamable HTTP
 * requests to a Container instance (which runs dist/http.js with the language
 * servers installed). One Container instance is kept warm per session id so the
 * language-server processes and their indexes survive across requests.
 *
 * Deploy: wrangler deploy   (requires the Workers Paid plan for Containers)
 */

import { Container, getContainer } from '@cloudflare/containers';

interface Env {
  LSP_CONTAINER: DurableObjectNamespace<LspContainer>;
  MCP_AUTH_TOKEN?: string;
}

export class LspContainer extends Container<Env> {
  defaultPort = 8080;
  // Keep the instance (and its language servers) alive between requests.
  sleepAfter = '1h';
  // The container expects the auth token; forward it from the Worker.
  envVars = {
    MCP_AUTH_TOKEN: (this.env.MCP_AUTH_TOKEN ?? '') as string,
  };

  override onStart(): void {
    console.log('LSP container started');
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/health') {
      return Response.json({ status: 'ok', service: 'lsp-mcp-server' });
    }

    if (url.pathname !== '/mcp') {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }

    // Optional edge gate. If MCP_AUTH_TOKEN is set on the Worker, require it
    // here too so unauthenticated traffic never reaches the container.
    if (env.MCP_AUTH_TOKEN && request.headers.get('authorization') !== `Bearer ${env.MCP_AUTH_TOKEN}`) {
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }

    // Sticky routing: reuse the container named by the MCP session id (or a
    // stable id for stateless clients) so the same language servers are reused.
    const sessionId = request.headers.get('mcp-session-id') ?? 'default';
    const container = getContainer(env.LSP_CONTAINER, sessionId);
    return container.fetch(request);
  },
};
