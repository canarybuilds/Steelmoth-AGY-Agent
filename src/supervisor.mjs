/**
 * Single warm `agy acp --stdio --sandbox` process supervisor for Steelmoth AGY Agent.
 *
 * Guarantees:
 *   - Max 1 warm child process at any time (0 at boot; lazy spawn on first delegated task).
 *   - Allowlist-only scrubbed child environment (zero Steelmoth secrets).
 *   - Process-group isolation (`detached: true`) + clean SIGTERM -> SIGKILL orphan reaping.
 *   - 8 MiB hard cap per NDJSON stdout line so runaway output cannot OOM the bridge.
 *   - Automatic idle sleep timer (default 10 minutes) freeing ~400 MB RAM in the Agent VM.
 *   - Fail-closed permission rejection for unsafe requests + zero retries on ToS restriction text.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_FRAME_BYTES,
  buildScrubbedAgyEnv,
  detectAccountDisabledText,
  isConsumerTierId,
  isGeminiModel,
} from './core.mjs';

export class AgySpecialistSupervisor {
  constructor(opts = {}) {
    this.agyBin = opts.agyBin || process.env.AGY_BIN || 'agy';
    this.workspaceDir = opts.workspaceDir || process.env.AGY_WORKSPACE || process.cwd();
    this.authMode = opts.authMode === 'gemini-api-key' ? 'gemini-api-key' : 'oauth-personal';
    this.geminiApiKey = opts.geminiApiKey || process.env.GEMINI_API_KEY || '';
    this.idleSleepMs = Math.max(60_000, Number(opts.idleSleepMs ?? 10 * 60_000));
    this.defaultModel = isGeminiModel(opts.defaultModel) ? opts.defaultModel : 'gemini-4-hydrogen-high';
    this.clientVersion = opts.clientVersion || '0.1.0';
    this.useSandbox = opts.useSandbox !== false;

    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.lineBuf = '';
    this.activeSessionId = null;
    this.googleTier = null;
    this.googleSignedIn = false;
    this.lastActivityAt = 0;
    this.idleTimer = null;
    this.inFlight = false;
    this.tmpDir = null;
    this.isolatedAppDataDir = null;
    this.onUpdate = null;

    this._onExit = () => this.forceKillSync();
    process.once('exit', this._onExit);
  }

  readRssMb() {
    if (!this.proc?.pid) return null;
    try {
      const st = fs.readFileSync(`/proc/${this.proc.pid}/status`, 'utf8');
      const m = st.match(/^VmRSS:\s+(\d+)\s+kB/m);
      return m ? Math.round(Number(m[1]) / 1024) : null;
    } catch {
      return null;
    }
  }

  status() {
    const awake = !!(this.proc && this.proc.exitCode === null);
    return {
      awake,
      pid: awake ? this.proc.pid : null,
      rssMb: awake ? this.readRssMb() : null,
      googleSignedIn: this.googleSignedIn,
      googleTier: this.googleTier,
      idleSeconds: awake && this.lastActivityAt ? Math.max(0, Math.round((Date.now() - this.lastActivityAt) / 1000)) : null,
      authMode: this.authMode,
      idleSleepMinutes: Math.round(this.idleSleepMs / 60_000),
    };
  }

  _bumpIdle() {
    this.lastActivityAt = Date.now();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.inFlight) void this.sleep();
    }, this.idleSleepMs);
    this.idleTimer.unref?.();
  }

  async _writeFrame(obj) {
    if (!this.proc?.stdin || this.proc.stdin.destroyed) throw new Error('agy acp stdin is not open');
    const line = `${JSON.stringify(obj)}\n`;
    if (!this.proc.stdin.write(line)) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('agy acp stdin backpressure timeout')), 10_000);
        this.proc.stdin.once('drain', () => { clearTimeout(t); resolve(); });
      });
    }
  }

  _rpc(method, params, timeoutMs = 30_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this._writeFrame({ jsonrpc: '2.0', id, method, params }).catch((e) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      });
    });
  }

  _handleLine(line) {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }

    // Server -> Client RPC request (e.g. session/request_permission)
    if (msg.method && msg.id !== undefined) {
      if (msg.method === 'session/request_permission') {
        const opts = Array.isArray(msg.params?.options) ? msg.params.options : [];
        // Lightweight helper fails closed on risky requests unless explicitly read-only inside workspace.
        const rejectOpt = opts.find((o) => o?.kind === 'reject_once');
        const reply = rejectOpt
          ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
          : { outcome: { outcome: 'cancelled' } };
        void this._writeFrame({ jsonrpc: '2.0', id: msg.id, result: reply }).catch(() => {});
      } else {
        void this._writeFrame({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Unsupported client RPC: ${msg.method}` },
        }).catch(() => {});
      }
      return;
    }

    // Notification (session/update)
    if (msg.method === 'session/update' && this.onUpdate) {
      this.onUpdate(msg.params);
      return;
    }

    // Response to our request
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message || `JSON-RPC error ${msg.error.code}`));
      else entry.resolve(msg.result);
    }
  }

  async ensureReady() {
    if (this.proc && this.proc.exitCode === null) return;
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-agy-agent-'));
    fs.chmodSync(this.tmpDir, 0o700);

    const args = ['acp', '--stdio'];
    if (this.useSandbox) args.push('--sandbox');

    // In gemini-api-key mode, isolate --app-data-dir and --gemini-dir so v1.5.19 cannot silently fall back to cached oauth-personal.
    if (this.authMode === 'gemini-api-key') {
      if (!this.geminiApiKey) throw new Error('GEMINI_API_KEY is required when authMode is gemini-api-key.');
      this.isolatedAppDataDir = path.join(this.tmpDir, 'api-profile');
      fs.mkdirSync(this.isolatedAppDataDir, { recursive: true, mode: 0o700 });
      args.push('--app-data-dir', this.isolatedAppDataDir, '--gemini-dir', path.join(this.tmpDir, 'gemini'));
    }

    const env = buildScrubbedAgyEnv(process.env, {
      tmpDir: this.tmpDir,
      authMode: this.authMode,
      geminiApiKey: this.geminiApiKey,
    });

    const child = spawn(this.agyBin, args, {
      cwd: this.workspaceDir,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = child;
    this.lineBuf = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this.lineBuf += chunk;
      if (Buffer.byteLength(this.lineBuf, 'utf8') > MAX_FRAME_BYTES) {
        const err = new Error(`agy acp stdout frame exceeded ${MAX_FRAME_BYTES} bytes`);
        for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
        this.pending.clear();
        this.forceKillSync();
        return;
      }
      let nl = this.lineBuf.indexOf('\n');
      while (nl >= 0) {
        const line = this.lineBuf.slice(0, nl);
        this.lineBuf = this.lineBuf.slice(nl + 1);
        this._handleLine(line);
        nl = this.lineBuf.indexOf('\n');
      }
    });

    child.on('exit', () => {
      const err = new Error('agy acp worker exited unexpectedly');
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
      this.pending.clear();
      this.proc = null;
      this.activeSessionId = null;
    });

    await this._rpc('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'steelmoth-agy-agent', version: this.clientVersion },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    }, 15_000);

    const authRes = await this._rpc('authenticate', { methodId: this.authMode }, 15_000);
    const tier = authRes?._meta?.antigravity?.tier;
    if (this.authMode === 'gemini-api-key' && isConsumerTierId(tier?.id)) {
      await this.sleep();
      throw new Error('Aborted: agy acp fell back to a consumer Google OAuth tier while gemini-api-key mode was requested.');
    }
    this.googleSignedIn = true;
    this.googleTier = typeof tier?.name === 'string' ? tier.name : (this.authMode === 'gemini-api-key' ? 'Gemini API Key' : null);
    this._bumpIdle();
  }

  async askSpecialist({ task, context, modelId, cwd }) {
    const model = isGeminiModel(modelId) ? modelId : this.defaultModel;
    if (!task || !String(task).trim()) throw new Error('task is required');

    this.inFlight = true;
    try {
      await this.ensureReady();
      const workdir = cwd && fs.existsSync(cwd) ? cwd : this.workspaceDir;
      if (!this.activeSessionId) {
        const created = await this._rpc('session/new', { cwd: workdir, mcpServers: [] }, 25_000);
        this.activeSessionId = created.sessionId;
      }
      await this._rpc('session/set_model', { sessionId: this.activeSessionId, modelId: model }, 10_000);

      let output = '';
      let accountDisabled = false;
      this.onUpdate = (params) => {
        const u = params?.update;
        if (u?.sessionUpdate === 'agent_message_chunk' && u?.content?.type === 'text') {
          output += String(u.content.text ?? '');
          if (detectAccountDisabledText(output)) accountDisabled = true;
        }
      };

      const promptBody = context
        ? `Context provided by Steelmoth:\n${String(context).trim()}\n\nTask:\n${String(task).trim()}`
        : String(task).trim();

      const res = await this._rpc(
        'session/prompt',
        { sessionId: this.activeSessionId, prompt: [{ type: 'text', text: promptBody }] },
        300_000,
      );
      this.onUpdate = null;
      this._bumpIdle();

      if (accountDisabled || detectAccountDisabledText(output)) {
        return {
          ok: false,
          accountDisabled: true,
          stopReason: res?.stopReason ?? 'end_turn',
          text: 'Google Antigravity reported an account restriction. Stopped immediately with zero retries.',
        };
      }
      return {
        ok: true,
        accountDisabled: false,
        sessionId: this.activeSessionId,
        modelId: model,
        stopReason: res?.stopReason ?? 'end_turn',
        text: output.trim(),
      };
    } finally {
      this.onUpdate = null;
      this.inFlight = false;
    }
  }

  async sleep() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const child = this.proc;
    if (!child) return;
    try {
      if (this.activeSessionId) {
        await Promise.race([
          this._rpc('session/close', { sessionId: this.activeSessionId }, 500),
          new Promise((r) => setTimeout(r, 500)),
        ]).catch(() => {});
      }
      child.stdin?.end();
    } catch { /* ignore */ }
    await new Promise((resolve) => {
      const killer = setTimeout(() => {
        this.forceKillSync();
        resolve();
      }, 2000);
      child.once('exit', () => { clearTimeout(killer); resolve(); });
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
    });
    this.proc = null;
    this.activeSessionId = null;
    if (this.tmpDir) {
      try { fs.rmSync(this.tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
      this.tmpDir = null;
    }
  }

  forceKillSync() {
    const pid = this.proc?.pid;
    if (pid) {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* ignore */ }
      try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
    }
    this.proc = null;
    this.activeSessionId = null;
  }
}
