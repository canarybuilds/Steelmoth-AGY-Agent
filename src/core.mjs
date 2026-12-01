/**
 * Pure core helpers for Steelmoth AGY Agent (Official Plugin #3).
 * Zero filesystem / network side effects — 100% unit-testable.
 */
import crypto from 'node:crypto';

export const PLUGIN_MANIFEST = {
  schemaVersion: 1,
  id: 'steelmoth-agy-agent',
  name: 'Steelmoth AGY Agent',
  version: '0.1.0',
  description: 'Lightweight Google Antigravity specialist helper running inside your isolated Agent VM.',
  category: 'agents',
  license: 'MIT',
  repoUrl: 'https://github.com/canarybuilds/Steelmoth-AGY-Agent',
  capabilities: {
    mcp: '/mcp',
    antigravityAgent: true,
  },
  requirements: ['Agent VM', 'agy CLI'],
  tools: [
    { name: 'agy_ask_specialist', title: 'Delegate task to Google Antigravity', tier: 'write' },
    { name: 'agy_status', title: 'Check Antigravity helper status', tier: 'read' },
    { name: 'agy_sleep', title: 'Put Antigravity helper to sleep', tier: 'read' },
  ],
};

export const MAX_FRAME_BYTES = 8 * 1024 * 1024; // 8 MiB hard stdout line cap

export function isGeminiModel(modelId) {
  const s = String(modelId ?? '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{1,79}$/.test(s) && s.startsWith('gemini-');
}

export function isConsumerTierId(tierId) {
  const s = String(tierId ?? '').trim().toLowerCase();
  return s.startsWith('g1-') || s.includes('consumer') || s.includes('pro-tier') || s.includes('ultra-tier');
}

export function detectAccountDisabledText(text) {
  return /this service has been disabled in this account|violation of terms of service/i.test(String(text ?? ''));
}

/**
 * Explicit allowlist-only child environment builder.
 * Guarantees no Steelmoth Vault, DB, or host provider secrets ever enter `/proc/<pid>/environ`.
 */
export function buildScrubbedAgyEnv(sourceEnv, opts = {}) {
  const clean = Object.create(null);
  const baseKeys = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TERM'];
  for (const k of baseKeys) {
    if (typeof sourceEnv[k] === 'string' && sourceEnv[k]) clean[k] = sourceEnv[k];
  }
  if (opts.tmpDir) clean.TMPDIR = opts.tmpDir;
  if (opts.authMode === 'oauth-personal') {
    for (const k of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) {
      if (typeof sourceEnv[k] === 'string' && sourceEnv[k]) clean[k] = sourceEnv[k];
    }
  } else if (opts.authMode === 'gemini-api-key' && opts.geminiApiKey) {
    clean.GEMINI_API_KEY = opts.geminiApiKey;
  }
  return clean;
}

export function verifySharedSecret(authHeader, expectedSecret) {
  if (!expectedSecret) return true;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedSecret, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
