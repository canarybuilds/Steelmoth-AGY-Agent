/**
 * Steelmoth AGY Agent HTTP server (default 127.0.0.1:8096).
 * Endpoints:
 *   GET  /plugin.json : Steelmoth Runtime Plugin manifest
 *   GET  /health      : Awake/sleeping status, RSS MB, Google plan tier
 *   POST /sleep       : Put warm agy acp worker to sleep immediately
 *   POST /mcp         : Streamable HTTP MCP (2025-06-18) exposing 3 curated tools
 */
import http from 'node:http';
import { PLUGIN_MANIFEST, verifySharedSecret } from './core.mjs';
import { AgySpecialistSupervisor } from './supervisor.mjs';

const PORT = Number(process.env.PORT || 8096);
const HOST = process.env.HOST || '127.0.0.1';
const SHARED_SECRET = (process.env.AGY_AGENT_SECRET || '').trim();

export function createAgyAgentServer(supervisor = new AgySpecialistSupervisor(), sharedSecret = SHARED_SECRET) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'GET' && url.pathname === '/plugin.json') {
      return json(200, PLUGIN_MANIFEST);
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      const authed = verifySharedSecret(req.headers.authorization, sharedSecret);
      return json(200, {
        ok: true,
        service: PLUGIN_MANIFEST.id,
        version: PLUGIN_MANIFEST.version,
        authRequired: !!sharedSecret,
        authenticated: authed,
        ...supervisor.status(),
      });
    }

    if (!verifySharedSecret(req.headers.authorization, sharedSecret)) {
      return json(401, { ok: false, error: 'Unauthorized' });
    }

    if (req.method === 'POST' && url.pathname === '/sleep') {
      await supervisor.sleep();
      return json(200, { ok: true, ...supervisor.status() });
    }

    if (req.method === 'POST' && url.pathname === '/mcp') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2 * 1024 * 1024) return json(413, { error: 'Payload too large' });
      }
      let msg;
      try { msg = JSON.parse(raw); } catch { return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }); }
      const id = msg?.id ?? null;

      if (msg?.method === 'initialize') {
        return json(200, {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
          },
        });
      }

      if (typeof msg?.method === 'string' && msg.method.startsWith('notifications/')) {
        res.writeHead(202, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (msg?.method === 'tools/list') {
        return json(200, {
          jsonrpc: '2.0',
          id,
          result: {
            tools: [
              {
                name: 'agy_ask_specialist',
                description: 'Delegate a self-contained coding, architecture, or deep-research task to Google Antigravity running inside your Agent VM. Pass any relevant plan or Notion text in context.',
                inputSchema: {
                  type: 'object',
                  required: ['task'],
                  properties: {
                    task: { type: 'string', description: 'Clear task description for Antigravity to solve.' },
                    context: { type: 'string', description: 'Optional plan or notes (e.g. from Notion or Memory) to pass along.' },
                    modelId: { type: 'string', description: 'Optional Gemini model slug (e.g. gemini-4-hydrogen-high).' },
                  },
                },
              },
              {
                name: 'agy_status',
                description: 'Check whether the Google Antigravity helper is awake or sleeping inside the Agent VM.',
                inputSchema: { type: 'object', properties: {} },
              },
              {
                name: 'agy_sleep',
                description: 'Put the Google Antigravity helper to sleep immediately to free Agent VM memory.',
                inputSchema: { type: 'object', properties: {} },
              },
            ],
          },
        });
      }

      if (msg?.method === 'tools/call') {
        const name = String(msg?.params?.name ?? '');
        const args = msg?.params?.arguments ?? {};
        try {
          if (name === 'agy_status') {
            return json(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(supervisor.status()) }] } });
          }
          if (name === 'agy_sleep') {
            await supervisor.sleep();
            return json(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Antigravity helper is now asleep.' }] } });
          }
          if (name === 'agy_ask_specialist') {
            const out = await supervisor.askSpecialist(args);
            return json(200, {
              jsonrpc: '2.0',
              id,
              result: {
                isError: !out.ok,
                content: [{ type: 'text', text: out.text }],
              },
            });
          }
          return json(200, { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] } });
        } catch (e) {
          return json(200, {
            jsonrpc: '2.0',
            id,
            result: { isError: true, content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }] },
          });
        }
      }

      return json(200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${msg?.method}` } });
    }

    return json(404, { error: 'Not found' });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const srv = createAgyAgentServer();
  srv.listen(PORT, HOST, () => {
    console.log(`[steelmoth-agy-agent] listening on http://${HOST}:${PORT}`);
  });
}
