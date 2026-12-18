/**
 * @fileoverview Sidecar Web Server for Antigravity Context Inspector
 * Runs in the background continuously when Antigravity starts, providing
 * live real-time context analytics embedded in the Antigravity Auxiliary Pane.
 */

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import os from 'node:os';
import {
  analyzeTranscript,
  analyzeGlobalTokensAsync,
  resolveTranscriptPath,
  warmupGlobalTokenIndex,
  getCachedWeeklyTokenSummary,
  flushDiskTokenIndexSync
} from '../../scripts/context-analyzer.mjs';
import {
  checkForUpdates,
  applyOneClickUpdate,
  getLocalVersion,
  restartSidecarService
} from '../../scripts/updater.mjs';
import { getOverallUnlockStatus, applyUnlock, restoreOriginal, savePreset, getSavedPreset, setAssessorDisabled, setAutoCompactOverride } from '../../scripts/context-unlocker.mjs';
import {
  fetchAccountQuota,
  listAccounts,
  captureCurrentAccountSnapshotAsync,
  switchAccountAsync,
  updateAccountAliasAsync,
  deleteAccountAsync,
  restartAntigravityApp
} from '../../scripts/account-manager.mjs';
import {
  getTaskMonitorData,
  markTaskRead,
  markAllTasksRead,
  getActivityHeatmapAsync
} from '../../scripts/task-monitor.mjs';
import {
  writeSidecarRuntime,
  removeSidecarRuntime,
  hasPendingMcpRefresh,
  clearPendingMcpRefresh
} from '../../scripts/sidecar-bridge.mjs';
import { getGoogleFontsCssForHtml } from '../../scripts/font-cache.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_JSON_PATH = join(__dirname, '..', '..', 'plugin.json');
const PORT = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '5173', 10);
const TOKEN = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '';
const HOST = '127.0.0.1';

const staticFileCache = new Map();
let cachedIndexHtml = null;
let lastClientActivityAt = 0;

const SHARED_CACHE_TTL = {
  heatmap: 60000,
  tasks: 5000,
  accounts: 15000,
  unlock: 60000,
  update: 180000
};

const sharedCache = {
  heatmap: null,
  heatmapAt: 0,
  heatmapPromise: null,
  tasks: null,
  tasksAt: 0,
  tasksLimit: 0,
  tasksPromise: null,
  tasksPromiseLimit: 0,
  accounts: null,
  accountsAt: 0,
  accountsPromise: null,
  unlock: null,
  unlockAt: 0,
  unlockPromise: null,
  update: null,
  updateAt: 0,
  updatePromise: null,
  warmedAt: 0,
  warmingPromise: null,
  p1WarmingPromise: null
};

let lastUiCommandPollAt = 0;
let pendingJumpCommand = null;
const waitingUiPollers = new Set();

function peekPendingJumpCommand() {
  if (!pendingJumpCommand) return null;
  if (pendingJumpCommand.expiresAt <= Date.now()) {
    pendingJumpCommand = null;
    return null;
  }
  return { type: 'jump-conversation', conversationId: pendingJumpCommand.conversationId };
}

function consumePendingJumpCommand() {
  if (!pendingJumpCommand) return null;
  if (pendingJumpCommand.expiresAt <= Date.now()) {
    pendingJumpCommand = null;
    return null;
  }
  const cmd = pendingJumpCommand;
  pendingJumpCommand = null;
  if (typeof cmd.onDelivered === 'function') {
    try { cmd.onDelivered(); } catch {}
  }
  return { type: 'jump-conversation', conversationId: cmd.conversationId };
}

function dispatchPendingJumpCommand() {
  const preview = peekPendingJumpCommand();
  if (!preview) return false;
  const waiters = Array.from(waitingUiPollers).reverse();
  for (const waiter of waiters) {
    if (waiter.deliver(preview)) {
      consumePendingJumpCommand();
      return true;
    }
  }
  return false;
}

function invalidateSharedTasks() {
  sharedCache.tasks = null;
  sharedCache.tasksAt = 0;
  sharedCache.tasksLimit = 0;
}

function invalidateSharedAccounts() {
  sharedCache.accounts = null;
  sharedCache.accountsAt = 0;
}

function invalidateSharedUnlock() {
  sharedCache.unlock = null;
  sharedCache.unlockAt = 0;
}

async function getSharedHeatmap({ days = 365, force = false } = {}) {
  const spanDays = Math.max(30, Math.min(365, Number(days) || 365));
  if (spanDays !== 365) {
    return getActivityHeatmapAsync({ days: spanDays, force: Boolean(force) });
  }
  const now = Date.now();
  if (!force && sharedCache.heatmap && now - sharedCache.heatmapAt < SHARED_CACHE_TTL.heatmap) {
    return sharedCache.heatmap;
  }
  if (!force && sharedCache.heatmapPromise) {
    return sharedCache.heatmapPromise;
  }
  const p = (async () => {
    const data = await getActivityHeatmapAsync({ days: 365, force: Boolean(force) });
    sharedCache.heatmap = data;
    sharedCache.heatmapAt = Date.now();
    return data;
  })();
  sharedCache.heatmapPromise = p;
  try {
    return await p;
  } finally {
    if (sharedCache.heatmapPromise === p) sharedCache.heatmapPromise = null;
  }
}

function sliceTasksPayload(data, limit) {
  if (!data || !Array.isArray(data.sessions) || data.sessions.length <= limit) {
    return data;
  }
  const sessions = data.sessions.slice(0, limit);
  return {
    ...data,
    counts: data.counts ? { ...data.counts, totalSessions: sessions.length } : data.counts,
    sessions
  };
}

async function getSharedTasks({ sessionLimit = 30, force = false } = {}) {
  const limit = Math.max(1, Math.min(200, Number(sessionLimit) || 30));
  const now = Date.now();
  if (!force && sharedCache.tasks && sharedCache.tasksLimit >= limit && now - sharedCache.tasksAt < SHARED_CACHE_TTL.tasks) {
    return sliceTasksPayload(sharedCache.tasks, limit);
  }
  if (!force && sharedCache.tasksPromise && sharedCache.tasksPromiseLimit >= limit) {
    const data = await sharedCache.tasksPromise;
    return sliceTasksPayload(data, limit);
  }

  const fetchLimit = Math.max(limit, 60);
  const p = (async () => {
    const data = await getTaskMonitorData({ sessionLimit: fetchLimit });
    sharedCache.tasks = data;
    sharedCache.tasksAt = Date.now();
    sharedCache.tasksLimit = fetchLimit;
    return data;
  })();
  sharedCache.tasksPromise = p;
  sharedCache.tasksPromiseLimit = fetchLimit;
  try {
    const data = await p;
    return sliceTasksPayload(data, limit);
  } finally {
    if (sharedCache.tasksPromise === p) {
      sharedCache.tasksPromise = null;
      sharedCache.tasksPromiseLimit = 0;
    }
  }
}

async function getSharedAccountsBundle({ force = false } = {}) {
  const now = Date.now();
  if (!force && sharedCache.accounts && now - sharedCache.accountsAt < SHARED_CACHE_TTL.accounts) {
    return sharedCache.accounts;
  }
  if (!force && sharedCache.accountsPromise) {
    return sharedCache.accountsPromise;
  }
  const p = (async () => {
    const quota = await fetchAccountQuota({ forceRefresh: Boolean(force) }).catch((err) => ({
      available: false,
      error: err.message
    }));
    const currentEmail = quota?.account?.email || '';
    const accounts = listAccounts({ currentEmail });
    accounts.weeklyTokenSummary = getCachedWeeklyTokenSummary();
    const bundle = { quota, accounts };
    sharedCache.accounts = bundle;
    sharedCache.accountsAt = Date.now();
    return bundle;
  })();
  sharedCache.accountsPromise = p;
  try {
    return await p;
  } finally {
    if (sharedCache.accountsPromise === p) sharedCache.accountsPromise = null;
  }
}

async function getSharedUnlockStatus({ force = false } = {}) {
  const now = Date.now();
  if (!force && sharedCache.unlock && now - sharedCache.unlockAt < SHARED_CACHE_TTL.unlock) {
    return sharedCache.unlock;
  }
  if (!force && sharedCache.unlockPromise) {
    return sharedCache.unlockPromise;
  }
  const p = (async () => {
    const data = await getOverallUnlockStatus({ forceRefresh: Boolean(force) });
    sharedCache.unlock = data;
    sharedCache.unlockAt = Date.now();
    return data;
  })();
  sharedCache.unlockPromise = p;
  try {
    return await p;
  } finally {
    if (sharedCache.unlockPromise === p) sharedCache.unlockPromise = null;
  }
}

async function getSharedUpdateCheck({ force = false } = {}) {
  const now = Date.now();
  if (!force && sharedCache.update && now - sharedCache.updateAt < SHARED_CACHE_TTL.update) {
    return sharedCache.update;
  }
  if (!force && sharedCache.updatePromise) {
    return sharedCache.updatePromise;
  }
  const p = (async () => {
    const data = await checkForUpdates();
    sharedCache.update = data;
    sharedCache.updateAt = Date.now();
    return data;
  })();
  sharedCache.updatePromise = p;
  try {
    return await p;
  } finally {
    if (sharedCache.updatePromise === p) sharedCache.updatePromise = null;
  }
}

async function warmSharedSidecarP0() {
  if (sharedCache.warmingPromise) return sharedCache.warmingPromise;
  const p = (async () => {
    await warmupGlobalTokenIndex().catch(() => null);
    await Promise.allSettled([
      getSharedHeatmap({ days: 365, force: false }).catch(() => null),
      getSharedTasks({ sessionLimit: 60, force: false }).catch(() => null)
    ]);
    sharedCache.warmedAt = Date.now();
  })();
  sharedCache.warmingPromise = p;
  try {
    await p;
  } finally {
    if (sharedCache.warmingPromise === p) sharedCache.warmingPromise = null;
  }
}

async function warmSharedSidecarP1() {
  if (sharedCache.p1WarmingPromise) return sharedCache.p1WarmingPromise;
  const p = (async () => {
    await getSharedAccountsBundle({ force: false }).catch(() => null);
  })();
  sharedCache.p1WarmingPromise = p;
  try {
    await p;
  } finally {
    if (sharedCache.p1WarmingPromise === p) sharedCache.p1WarmingPromise = null;
  }
}

async function warmSharedSidecarCaches() {
  await warmSharedSidecarP0();
  await warmSharedSidecarP1();
}

function readStaticCached(filePath, encoding = null) {
  const mtimeMs = statSync(filePath).mtimeMs;
  const cached = staticFileCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.content;
  }
  const content = encoding ? readFileSync(filePath, encoding) : readFileSync(filePath);
  staticFileCache.set(filePath, { mtimeMs, content });
  return content;
}

// Read preload.js if available from sidecar_sdk, or use fallback
let preloadJs = '';
const sdkPreload = join(os.homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js');
if (existsSync(sdkPreload)) {
  preloadJs = readFileSync(sdkPreload, 'utf8');
} else {
  preloadJs = `
    window.sidecar = {
      conversationId: new URLSearchParams(window.location.search).get('conversationId') || '',
      fetch: (url, opts = {}) => fetch(url, opts)
    };
  `;
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)
    || /^vscode-webview:\/\//i.test(origin)
    || /^antigravity:\/\//i.test(origin)
    || /^file:\/\//i.test(origin);
}

function getCorsHeaders(req) {
  const origin = req?.headers?.origin;
  if (!origin || !isAllowedOrigin(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin'
  };
}

const PUBLIC_STATIC_GET_PATHS = new Set([
  '/',
  '/index.html',
  '/preload.js',
  '/logo.svg',
  '/assets/logo.svg',
  '/theme.css',
  '/assets/theme.css'
]);

function validateToken(req, url) {
  if (req.method === 'GET' && PUBLIC_STATIC_GET_PATHS.has(url.pathname)) return true;
  if (!TOKEN) return true;
  const provided = req.headers['x-sidecar-token'] || url.searchParams.get('token');
  return provided === TOKEN;
}

function sendJson(res, status, data, req = null, cacheNoStore = true) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...getCorsHeaders(req)
  };
  if (cacheNoStore) {
    headers['Cache-Control'] = 'no-cache';
  }
  if (status === 413) {
    headers['Connection'] = 'close';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    let tooLarge = false;

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        tooLarge = true;
        settled = true;
        req.pause();
        reject(createHttpError(413, 'Request body exceeds limit'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled || tooLarge) return;
      settled = true;
      const bodyStr = Buffer.concat(chunks).toString('utf8').trim();
      if (!bodyStr) return resolve({});
      let parsed;
      try {
        parsed = JSON.parse(bodyStr);
      } catch {
        reject(createHttpError(400, 'Invalid JSON request body'));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(createHttpError(400, 'JSON request body must be an object'));
        return;
      }
      resolve(parsed);
    });
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const origin = req.headers.origin;

  if (origin && !isAllowedOrigin(origin)) {
    sendJson(res, 403, { error: 'Forbidden origin' }, req);
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...getCorsHeaders(req),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Sidecar-Token'
    });
    res.end();
    return;
  }

  // Token validation
  if (!validateToken(req, url)) {
    sendJson(res, 401, { error: 'Unauthorized sidecar request' }, req);
    return;
  }

  if (
    url.pathname.startsWith('/api/') &&
    url.pathname !== '/api/plugin/reload' &&
    url.pathname !== '/api/ui-commands/poll'
  ) {
    lastClientActivityAt = Date.now();
  }

  // API: Authenticated Plugin Service Reload / Stop (for install & uninstall scripts from external terminals)
  if (url.pathname === '/api/plugin/reload' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      if (payload.mode === 'refresh-mcp') {
        const refreshed = await restartSidecarService({ allowSelfRespawn: false, mode: 'refresh-mcp' });
        if (refreshed) {
          clearPendingMcpRefresh();
        }
        sendJson(res, 200, { success: Boolean(refreshed), mode: 'refresh-mcp', mcpRefreshed: Boolean(refreshed) }, req, false);
        return;
      }
      const mode = payload.mode === 'stop' ? 'stop' : 'restart';
      const skipMcp = Boolean(payload.skipMcp);
      try { flushDiskTokenIndexSync(); } catch {}
      sendJson(res, 200, { success: true, mode, reloading: true }, req, false);
      setTimeout(() => {
        restartSidecarService({ allowSelfRespawn: mode !== 'stop', mode, skipMcp }).catch(() => {});
      }, 60);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { success: false, error: err.message }, req);
    }
    return;
  }

  // Preload script route
  if (url.pathname === '/preload.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(preloadJs);
    return;
  }

  // API: Get Global Tokens (Aggregated local metrics)
  if (url.pathname === '/api/global-tokens') {
    try {
      const range = url.searchParams.get('range') || 'today';
      const start = url.searchParams.get('start') || '';
      const end = url.searchParams.get('end') || '';
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      if (force) {
        sharedCache.heatmap = null;
        sharedCache.heatmapAt = 0;
      }
      const data = await analyzeGlobalTokensAsync(range, { start, end, force });
      sendJson(res, 200, data, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Get 365-day Activity Heatmap (Shared Engine Cache)
  if (url.pathname === '/api/heatmap' && req.method === 'GET') {
    try {
      const days = Math.max(30, Math.min(365, Number(url.searchParams.get('days')) || 365));
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const data = await getSharedHeatmap({ days, force });
      sendJson(res, 200, data, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Unified Dashboard Bootstrap Snapshot (Shared between Left MCP Dashboard & Right Sidecar)
  if (url.pathname === '/api/dashboard-bootstrap' && req.method === 'GET') {
    try {
      const wait = url.searchParams.get('wait') === '1' || url.searchParams.get('wait') === 'true';
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('sessionLimit')) || 60));
      if (wait) {
        await warmSharedSidecarP0();
        if (!sharedCache.accounts) {
          warmSharedSidecarP1().catch(() => {});
        }
      } else {
        if (!sharedCache.warmedAt && !sharedCache.warmingPromise) {
          warmSharedSidecarP0().catch(() => {});
        }
        if (sharedCache.warmedAt && !sharedCache.accounts && !sharedCache.p1WarmingPromise) {
          warmSharedSidecarP1().catch(() => {});
        }
      }
      const cachedTasks = sliceTasksPayload(sharedCache.tasks, limit);
      const payload = {
        preset: getSavedPreset(),
        tasks: cachedTasks,
        heatmap: sharedCache.heatmap,
        accounts: sharedCache.accounts,
        unlockStatus: sharedCache.unlock,
        warmedAt: sharedCache.warmedAt,
        warming: Boolean(sharedCache.warmingPromise)
      };
      sendJson(res, 200, payload, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Get Single Conversation Context Metrics
  if (url.pathname === '/api/context') {
    try {
      let convId = url.searchParams.get('conversationId') || process.env.ANTIGRAVITY_CONVERSATION_ID;
      const transcriptPath = resolveTranscriptPath(convId);
      if (!transcriptPath) {
        sendJson(res, 404, { error: 'No active conversation transcript found' }, req);
        return;
      }
      if (!convId) {
        const m = transcriptPath.match(/brain[/\\]([^/\\]+)/);
        if (m) convId = m[1];
      }
      const data = await analyzeTranscript(transcriptPath, { conversationId: convId });

      // Inject saved preset & budget limit into response
      try {
        const presetInfo = getSavedPreset();
        if (data && data.overview) {
          data.overview.activePreset = presetInfo.preset;
          data.overview.targetLimit = presetInfo.targetLimit;
          if (presetInfo.targetLimit) {
            data.overview.effectiveLimit = presetInfo.targetLimit;
          }
        }
      } catch {}

      sendJson(res, 200, data, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Check for Updates
  if (url.pathname === '/api/update/check') {
    try {
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const data = await getSharedUpdateCheck({ force });
      sendJson(res, 200, data, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: One-Click Apply Update
  if (url.pathname === '/api/update/apply' && req.method === 'POST') {
    try {
      const result = await applyOneClickUpdate();
      sharedCache.update = null;
      sharedCache.updateAt = 0;
      sendJson(res, 200, result, req, false);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Get Context Unlock Status & Preset
  if (url.pathname === '/api/context/unlock-status') {
    try {
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const data = await getSharedUnlockStatus({ force });
      sendJson(res, 200, data, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Apply Context Unlock (hot patch binary & resign)
  if (url.pathname === '/api/context/unlock' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const result = await applyUnlock(payload.target || 'desktop', {
        contextUnlock: payload.contextUnlock !== false,
        assessor: Boolean(payload.assessor),
        preset: payload.preset || null
      });
      invalidateSharedUnlock();
      sendJson(res, 200, result, req, false);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { error: err.message }, req);
    }
    return;
  }

  // API: Set / clear AGY_CLI_AUTO_COMPACT_OVERRIDE in the shell rc (enables 900K without patching)
  if (url.pathname === '/api/context/env' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const result = setAutoCompactOverride(payload.value == null ? null : String(payload.value));
      invalidateSharedUnlock();
      sendJson(res, 200, result, req, false);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { error: err.message }, req);
    }
    return;
  }

  // API: Restore Original Binary from Backup
  if (url.pathname === '/api/context/restore' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const result = await restoreOriginal(payload.target || 'desktop');
      invalidateSharedUnlock();
      sendJson(res, 200, result, req, false);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { error: err.message }, req);
    }
    return;
  }

  // API: Toggle Gate S (keep the Jetski command assessor / background safety monitors disabled)
  if (url.pathname === '/api/context/assessor' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const result = await setAssessorDisabled(Boolean(payload.disabled), payload.target || 'all');
      invalidateSharedUnlock();
      sendJson(res, 200, result, req, false);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { error: err.message }, req);
    }
    return;
  }

  // API: Set Context Preset (e.g. 900k, 512k, 256k)
  if (url.pathname === '/api/context/preset' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const result = savePreset(payload.preset || '512k');
      invalidateSharedUnlock();
      sendJson(res, 200, result, req, false);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { error: err.message }, req);
    }
    return;
  }

  // API: Get Context Preset
  if (url.pathname === '/api/context/preset' && req.method === 'GET') {
    try {
      const data = getSavedPreset();
      sendJson(res, 200, data, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Get Live Account & Model Quotas
  if (url.pathname === '/api/quota' && req.method === 'GET') {
    try {
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const debug = url.searchParams.get('debug') === '1' || url.searchParams.get('debug') === 'true';
      if (debug) {
        const data = await fetchAccountQuota({ forceRefresh: force, debug: true });
        sendJson(res, 200, data, req);
        return;
      }
      const bundle = await getSharedAccountsBundle({ force });
      sendJson(res, 200, bundle.quota, req);
    } catch (err) {
      sendJson(res, 500, { available: false, error: err.message }, req);
    }
    return;
  }

  // API: List Captured Account Snapshots
  if (url.pathname === '/api/accounts' && req.method === 'GET') {
    try {
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const bundle = await getSharedAccountsBundle({ force });
      sendJson(res, 200, bundle.accounts, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Capture Current Account Snapshot Manually
  if (url.pathname === '/api/accounts/capture' && req.method === 'POST') {
    try {
      const quota = await fetchAccountQuota({ forceRefresh: true, autoCapture: false });
      if (!quota?.available || !quota?.account?.email) {
        sendJson(res, 200, {
          captured: false,
          error: quota?.error || '未能识别当前登录账号，请确认 Antigravity 已登录并运行中。'
        }, req);
        return;
      }
      const captureStatus = await captureCurrentAccountSnapshotAsync(quota);
      const list = listAccounts({ currentEmail: quota.account.email });
      invalidateSharedAccounts();
      sendJson(res, 200, { ...captureStatus, ...list }, req);
    } catch (err) {
      sendJson(res, 500, { captured: false, error: err.message }, req);
    }
    return;
  }

  // API: Switch Active Account Credential Snapshot
  if (url.pathname === '/api/accounts/switch' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      let quota = await Promise.race([
        fetchAccountQuota({ forceRefresh: true, autoCapture: false }).catch(() => null),
        new Promise(resolve => setTimeout(() => resolve(null), 2500))
      ]);
      if (!quota?.available) {
        const cachedQuota = await fetchAccountQuota({ forceRefresh: false, autoCapture: false }).catch(() => null);
        if (cachedQuota?.available) quota = cachedQuota;
        else quota = null;
      }
      const result = await switchAccountAsync(payload.accountId, { currentQuota: quota });
      invalidateSharedAccounts();
      sendJson(res, result.success ? 200 : 400, result, req);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { success: false, error: err.message }, req);
    }
    return;
  }

  // API: Update Account Alias
  if (url.pathname === '/api/accounts/alias' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const result = await updateAccountAliasAsync(payload.accountId, payload.alias);
      invalidateSharedAccounts();
      sendJson(res, result.success ? 200 : 400, result, req);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { success: false, error: err.message }, req);
    }
    return;
  }

  // API: Delete Stored Account Snapshot
  if (url.pathname === '/api/accounts/delete' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const result = await deleteAccountAsync(payload.accountId);
      invalidateSharedAccounts();
      sendJson(res, result.success ? 200 : 400, result, req);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { success: false, error: err.message }, req);
    }
    return;
  }

  // API: One-Click Restart Antigravity Client
  if (url.pathname === '/api/app/restart' && req.method === 'POST') {
    try {
      const result = restartAntigravityApp();
      sendJson(res, result.success ? 200 : 400, result, req);
    } catch (err) {
      sendJson(res, 500, { success: false, error: err.message }, req);
    }
    return;
  }

  // API: Multi-Task Monitor (Running & Completed Unread)
  if (url.pathname === '/api/tasks' && req.method === 'GET') {
    try {
      const sessionLimit = Math.max(1, Math.min(200, Number(url.searchParams.get('sessionLimit')) || 30));
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const data = await getSharedTasks({ sessionLimit, force });
      sendJson(res, 200, data, req);
    } catch (err) {
      sendJson(res, 500, { error: err.message }, req);
    }
    return;
  }

  // API: Mark Unread Task(s) Read
  if (url.pathname === '/api/tasks/read' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const result = payload.all
        ? markAllTasksRead(Array.isArray(payload.items) ? payload.items : [])
        : markTaskRead(payload.conversationId, payload.updateTimeMs);
      invalidateSharedTasks();
      sendJson(res, result.success ? 200 : 400, result, req);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { success: false, error: err.message }, req);
    }
    return;
  }

  // API: Long-Poll for UI Commands (Wakes immediately on jump-conversation; avoids periodic short-poll noise)
  if (url.pathname === '/api/ui-commands/poll' && req.method === 'GET') {
    lastUiCommandPollAt = Date.now();
    const rawWaitMs = url.searchParams.get('waitMs');
    const parsedWaitMs = rawWaitMs === null || rawWaitMs === '' ? 22000 : Number(rawWaitMs);
    const waitMs = Number.isFinite(parsedWaitMs)
      ? Math.max(0, Math.min(25000, Math.trunc(parsedWaitMs)))
      : 22000;

    const immediateCommand = consumePendingJumpCommand();
    if (immediateCommand || waitMs <= 0) {
      sendJson(res, 200, { command: immediateCommand }, req, true);
      return;
    }

    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      waitingUiPollers.delete(waiter);
      req.off('close', onReqClose);
      res.off('close', onResClose);
    };

    const onResClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
    };

    const onReqClose = () => {
      if (settled) return;
      if (req.aborted || res.destroyed || !req.complete) {
        settled = true;
        cleanup();
      }
    };

    const waiter = {
      deliver(command) {
        if (settled || res.writableEnded || res.destroyed || req.aborted) {
          if (!settled) {
            settled = true;
            cleanup();
          }
          return false;
        }
        settled = true;
        cleanup();
        lastUiCommandPollAt = Date.now();
        try {
          sendJson(res, 200, { command }, req, true);
          return true;
        } catch {
          return false;
        }
      }
    };

    timer = setTimeout(() => {
      waiter.deliver(null);
    }, waitMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    req.on('close', onReqClose);
    res.on('close', onResClose);
    waitingUiPollers.add(waiter);
    return;
  }

  // API: Relay Conversation Switch Command to Active Sidecar UI
  if (url.pathname === '/api/ui-commands/jump-conversation' && req.method === 'POST') {
    try {
      const payload = await readJsonBody(req);
      const conversationId = String(payload.conversationId || '').trim();
      if (!conversationId || !/^[a-zA-Z0-9_-]+$/.test(conversationId)) {
        sendJson(res, 400, { success: false, error: '非法的会话 ID' }, req);
        return;
      }

      const isSidecarPollerActive =
        waitingUiPollers.size > 0 ||
        (lastUiCommandPollAt > 0 && (Date.now() - lastUiCommandPollAt < 30000));
      if (isSidecarPollerActive) {
        const delivered = await new Promise((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            if (pendingJumpCommand && pendingJumpCommand.onDelivered === done) {
              pendingJumpCommand.onDelivered = null;
            }
            resolve(false);
          }, 1800);
          const done = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(true);
          };
          pendingJumpCommand = {
            conversationId,
            expiresAt: Date.now() + 15000,
            onDelivered: done
          };
          dispatchPendingJumpCommand();
        });
        if (delivered) {
          sendJson(res, 200, { success: true, jumped: true, delivered: true, activeClients: 1 }, req, false);
          return;
        }
      } else {
        pendingJumpCommand = { conversationId, expiresAt: Date.now() + 15000, onDelivered: null };
      }

      sendJson(res, 200, {
        success: true,
        jumped: false,
        delivered: false,
        queued: true,
        activeClients: 0,
        reason: 'no_sidecar_client'
      }, req, false);
    } catch (err) {
      sendJson(res, err.statusCode || 500, { success: false, error: err.message }, req);
    }
    return;
  }

  // Serve Unified Shared Theme CSS (Single Source of Truth)
  if (url.pathname === '/theme.css' || url.pathname === '/assets/theme.css') {
    try {
      const themePath = join(__dirname, '..', '..', 'assets', 'theme.css');
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(readStaticCached(themePath, 'utf8'));
    } catch (e) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Theme CSS not found');
    }
    return;
  }

  // Serve Plugin Logo
  if (url.pathname === '/logo.svg' || url.pathname === '/assets/logo.svg') {
    try {
      const logoPath = join(__dirname, '..', '..', 'assets', 'logo.svg');
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      res.end(readStaticCached(logoPath));
    } catch (e) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Logo not found');
    }
    return;
  }

  // Serve Main Dashboard HTML (dynamically injecting plugin.json version & locally cached Google Fonts CSS)
  if (url.pathname === '/' || url.pathname === '/index.html') {
    try {
      const htmlPath = join(__dirname, 'index.html');
      const htmlMtimeMs = statSync(htmlPath).mtimeMs;
      const pluginMtimeMs = existsSync(PLUGIN_JSON_PATH) ? statSync(PLUGIN_JSON_PATH).mtimeMs : 0;
      const { css: fontsCss, mtimeMs: fontsMtimeMs } = getGoogleFontsCssForHtml();
      let html;
      if (
        cachedIndexHtml &&
        cachedIndexHtml.htmlMtimeMs === htmlMtimeMs &&
        cachedIndexHtml.pluginMtimeMs === pluginMtimeMs &&
        cachedIndexHtml.fontsMtimeMs === fontsMtimeMs
      ) {
        html = cachedIndexHtml.html;
      } else {
        html = readFileSync(htmlPath, 'utf8')
          .replace('/* __AGY_GOOGLE_FONTS_CSS__ */', () => fontsCss)
          .replaceAll('__AGY_PLUGIN_VERSION__', getLocalVersion());
        cachedIndexHtml = { htmlMtimeMs, pluginMtimeMs, fontsMtimeMs, html };
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Error loading dashboard: ' + err.message);
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

server.keepAliveTimeout = 5000;
server.headersTimeout = 10000;

server.listen(PORT, HOST, () => {
  try {
    writeSidecarRuntime({ port: PORT, host: HOST, token: TOKEN });
  } catch (err) {
    console.warn('[agy-context] Failed to write sidecar runtime descriptor:', err.message);
  }
  console.log(`[agy-context] Background Sidecar daemon listening on http://${HOST}:${PORT}`);
  getGoogleFontsCssForHtml();
  const warmupTimer = setTimeout(() => {
    warmSharedSidecarP0().catch(() => {});
  }, 250);
  if (typeof warmupTimer.unref === 'function') {
    warmupTimer.unref();
  }
  const p1WarmupTimer = setTimeout(() => {
    warmSharedSidecarP1().catch(() => {});
  }, 1200);
  if (typeof p1WarmupTimer.unref === 'function') {
    p1WarmupTimer.unref();
  }
  if (hasPendingMcpRefresh()) {
    const pendingMcpTimer = setTimeout(async () => {
      try {
        if (!hasPendingMcpRefresh()) return;
        const refreshed = await restartSidecarService({ allowSelfRespawn: false, mode: 'refresh-mcp' });
        if (refreshed) {
          clearPendingMcpRefresh();
        }
      } catch {}
    }, 600);
    if (typeof pendingMcpTimer.unref === 'function') {
      pendingMcpTimer.unref();
    }
  }
  // Periodic background refresh ONLY when a UI client had real recent activity (zero idle wakeups)
  const warmRefreshInterval = setInterval(() => {
    const isRecentlyActive =
      lastClientActivityAt > 0 && Date.now() - lastClientActivityAt < 3 * 60 * 1000;
    if (!isRecentlyActive) return;
    warmSharedSidecarP0()
      .then(() => getSharedAccountsBundle({ force: false }).catch(() => null))
      .catch(() => {});
  }, 180000);
  if (typeof warmRefreshInterval.unref === 'function') {
    warmRefreshInterval.unref();
  }
});

const cleanupSidecarRuntime = () => {
  try { flushDiskTokenIndexSync(); } catch {}
  removeSidecarRuntime();
};
process.on('exit', cleanupSidecarRuntime);
process.on('SIGINT', () => {
  cleanupSidecarRuntime();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanupSidecarRuntime();
  process.exit(0);
});
