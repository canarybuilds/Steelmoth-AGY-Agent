import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PLUGIN_MANIFEST,
  buildScrubbedAgyEnv,
  detectAccountDisabledText,
  isConsumerTierId,
  isGeminiModel,
  verifySharedSecret,
} from '../src/core.mjs';
import { AgySpecialistSupervisor } from '../src/supervisor.mjs';
import { createAgyAgentServer } from '../src/server.mjs';

function writeFakeAgy(dir, mode = 'normal') {
  const script = path.join(dir, `fake-agy-${mode}.mjs`);
  fs.writeFileSync(script, `#!/usr/bin/env node
import readline from 'node:readline';
const mode = ${JSON.stringify(mode)};
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  if (msg.method === 'initialize') {
    if (msg.params?.clientInfo?.name !== 'steelmoth-agy-agent') {
      return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'dishonest clientInfo' } });
    }
    return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  }
  if (msg.method === 'authenticate') {
    const tier = mode === 'silent-fallback'
      ? { id: 'g1-pro-tier', name: 'Google AI Pro' }
      : msg.params.methodId === 'oauth-personal'
        ? { id: 'g1-pro-tier', name: 'Google AI Pro' }
        : { id: 'api-key', name: 'Gemini API Key' };
    return send({ jsonrpc: '2.0', id: msg.id, result: { _meta: { antigravity: { tier } } } });
  }
  if (msg.method === 'session/new') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-123' } });
  }
  if (msg.method === 'session/set_model') {
    return send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
  if (msg.method === 'session/close') {
    return send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
  if (msg.method === 'session/prompt') {
    if (mode === 'disabled') {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ This service has been disabled in this account for violation of Terms of Service.' } } } });
      return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
    if (mode === 'oversize') {
      process.stdout.write('x'.repeat(9 * 1024 * 1024) + '\\n');
      return;
    }
    const leaked = ['SESSION_SECRET', 'BROKER_TOKEN_FILE', 'PG_PASSWORD_FILE', 'MISTRAL_API_KEY'].filter((k) => !!process.env[k]);
    const text = leaked.length ? 'LEAK:' + leaked.join(',') : 'DONE:' + (msg.params.prompt[0]?.text || '');
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`, { mode: 0o755 });
  return script;
}

describe('Steelmoth AGY Agent', () => {
  test('core helpers scrub env secrets, enforce Gemini-only models, and verify Bearer secrets', () => {
    const clean = buildScrubbedAgyEnv({
      PATH: '/usr/bin',
      HOME: '/home/agent',
      SESSION_SECRET: 'canary-session',
      BROKER_TOKEN_FILE: '/etc/broker.tok',
      PG_PASSWORD_FILE: '/etc/pg.pw',
      XAI_API_KEY: 'canary-xai',
    }, { authMode: 'oauth-personal', tmpDir: '/tmp/isolated' });
    assert.equal(clean.PATH, '/usr/bin');
    assert.equal(clean.SESSION_SECRET, undefined);
    assert.equal(clean.BROKER_TOKEN_FILE, undefined);
    assert.equal(clean.PG_PASSWORD_FILE, undefined);
    assert.equal(clean.XAI_API_KEY, undefined);

    assert.equal(isGeminiModel('gemini-4-hydrogen-high'), true);
    assert.equal(isGeminiModel('claude-opus-5-5-high'), false);
    assert.equal(isConsumerTierId('g1-pro-tier'), true);
    assert.equal(detectAccountDisabledText('⚠ This service has been disabled in this account'), true);
    assert.equal(verifySharedSecret('Bearer topsecret', 'topsecret'), true);
    assert.equal(verifySharedSecret('Bearer wrong', 'topsecret'), false);
  });

  test('delegates Notion coding plan cleanly with zero leaked env vars and sleeps cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-agy-agent-test-'));
    const fakeBin = writeFakeAgy(tmp, 'normal');
    process.env.SESSION_SECRET = 'canary-secret-never-leak';
    process.env.BROKER_TOKEN_FILE = '/tmp/canary-broker';

    const sup = new AgySpecialistSupervisor({ agyBin: fakeBin, workspaceDir: tmp, useSandbox: false });
    const res = await sup.askSpecialist({
      task: 'Implement step 1',
      context: 'Notion Coding Plan: add dark mode toggle',
      modelId: 'gemini-4-hydrogen-high',
    });
    assert.equal(res.ok, true);
    assert.match(res.text, /Notion Coding Plan: add dark mode toggle/);
    assert.doesNotMatch(res.text, /LEAK:/);
    assert.equal(sup.status().awake, true);

    await sup.sleep();
    assert.equal(sup.status().awake, false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('trips zero-retry circuit breaker on silent account-disabled end_turn chunk', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-agy-agent-dis-'));
    const sup = new AgySpecialistSupervisor({ agyBin: writeFakeAgy(tmp, 'disabled'), workspaceDir: tmp, useSandbox: false });
    const res = await sup.askSpecialist({ task: 'hello' });
    assert.equal(res.ok, false);
    assert.equal(res.accountDisabled, true);
    await sup.sleep();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('aborts fail-closed if gemini-api-key mode silently falls back to g1 consumer tier', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-agy-agent-fb-'));
    const sup = new AgySpecialistSupervisor({
      agyBin: writeFakeAgy(tmp, 'silent-fallback'),
      workspaceDir: tmp,
      authMode: 'gemini-api-key',
      geminiApiKey: 'test-key',
      useSandbox: false,
    });
    await assert.rejects(() => sup.askSpecialist({ task: 'hello' }), /consumer Google OAuth tier/);
    assert.equal(sup.status().awake, false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('kills runaway >8 MiB stdout frame without OOM and exposes valid /plugin.json + /mcp', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-agy-agent-big-'));
    const sup = new AgySpecialistSupervisor({ agyBin: writeFakeAgy(tmp, 'oversize'), workspaceDir: tmp, useSandbox: false });
    await assert.rejects(() => sup.askSpecialist({ task: 'boom' }), /exceeded/);
    assert.equal(sup.status().awake, false);

    const srv = createAgyAgentServer(sup, 's3cr3t');
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const manifest = await (await fetch(`http://127.0.0.1:${port}/plugin.json`)).json();
    assert.equal(manifest.id, PLUGIN_MANIFEST.id);
    assert.equal(manifest.name, 'Antigravity Sub-agent');
    const unauth = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);
    const notif = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { Authorization: 'Bearer s3cr3t', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notif.status, 202);
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
