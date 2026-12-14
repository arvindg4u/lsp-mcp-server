#!/usr/bin/env node
/**
 * HTTP entry point for the containerized LSP-MCP server.
 *
 * The stdio entry (`src/index.ts`) is for local editor use. This entry runs the
 * same MCP server inside a Cloudflare Container and serves it over the MCP
 * Streamable HTTP transport so a Worker (in front) can proxy to it.
 *
 * Copyright (c) 2026 Ivan Iraci <ivan.iraci@professioneit.com>
 * SPDX-License-Identifier: MIT
 */

import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { buildServer } from './index.js';
import { log, setLogLevel } from './utils/logger.js';

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '0.0.0.0';
// Optional bearer token; when set, every request must present it. This is the
// shared secret the Worker forwards so the container is never publicly open.
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN ?? '';

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return undefined;
  const raw = Buffer.concat(chunks).toString('utf-8');
  return raw ? JSON.parse(raw) : undefined;
}

async function main(): Promise<void> {
  setLogLevel(process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info');

  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }

      if (req.url !== '/mcp') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
        return;
      }

      if (AUTH_TOKEN && req.headers['authorization'] !== `Bearer ${AUTH_TOKEN}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      const sessionId = req.headers['mcp-session-id'] as string | undefined;
      let transport = sessionId ? sessions.get(sessionId) : undefined;

      if (!transport) {
        const created = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id: string) => {
            sessions.set(id, created);
          },
        });
        // A Server instance can only drive one transport, so each HTTP session
        // gets its own Server. Shared managers keep language-server processes
        // and indexes alive across sessions.
        const sessionServer = await buildServer();
        created.onclose = () => {
          if (created.sessionId) sessions.delete(created.sessionId);
          void sessionServer.close();
        };
        // The SDK's Transport type marks onclose as required while the streamable
        // transport exposes it as optional; the runtime contract is compatible.
        await sessionServer.connect(created as unknown as Transport);
        transport = created;
      }

      const body = req.method === 'POST' ? await readJsonBody(req) : undefined;
      await transport.handleRequest(req, res, body);
    } catch (error) {
      log('error', `HTTP handler failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
      }
      res.end(JSON.stringify({ error: 'internal_error' }));
    }
  });

  const shutdown = async (): Promise<void> => {
    log('info', 'Shutting down HTTP server...');
    httpServer.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  httpServer.listen(PORT, HOST, () => {
    log('info', `LSP-MCP HTTP server listening on ${HOST}:${PORT} (endpoint /mcp)`);
  });
}

main().catch((error) => {
  log('error', `Fatal error: ${error}`);
  process.exit(1);
});
