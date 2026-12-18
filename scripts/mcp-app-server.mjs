/**
 * @fileoverview Zero-dependency stdio MCP App Server for Antigravity Context Inspector.
 * Exposes the full-page Left Sidebar dashboard (`global` entrypoint) and app-only
 * backend tools sharing the exact same scripts/*.mjs engine as the right Sidecar.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  analyzeTranscript,
  analyzeGlobalTokensAsync,
  resolveTranscriptPath,
  getCachedWeeklyTokenSummary,
  flushDiskTokenIndexSync
} from './context-analyzer.mjs';
import {
  getTaskMonitorData,
  markTaskRead,
  markAllTasksRead,
  getActivityHeatmapAsync
} from './task-monitor.mjs';
import {
  fetchAccountQuota,
  listAccounts,
  captureCurrentAccountSnapshotAsync,
  switchAccountAsync,
  updateAccountAliasAsync,
  deleteAccountAsync,
  restartAntigravityApp,
  readLiveQuotaCache
} from './account-manager.mjs';
import { callSidecarApi } from './sidecar-bridge.mjs';
import {
  getOverallUnlockStatus,
  applyUnlock,
  restoreOriginal,
  savePreset,
  getSavedPreset,
  setAssessorDisabled,
  setAutoCompactOverride
} from './context-unlocker.mjs';
import {
  checkForUpdates,
  applyOneClickUpdate,
  getLocalVersion
} from './updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const APP_DATA_DIR = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
const DASHBOARD_URI = 'ui://agy-context/dashboard.html';
const DASHBOARD_MIME = 'text/html;profile=mcp-app';
const LOGO_PATH = path.join(PLUGIN_ROOT, 'assets', 'logo.svg');
const PLUGIN_JSON_PATH = path.join(PLUGIN_ROOT, 'plugin.json');
const DEFAULT_HTML_PATH = path.join(PLUGIN_ROOT, 'mcp-app', 'dashboard.html');

const APP_ONLY_META = {
  ui: { visibility: ['app'] }
};

const TOOLS = [
  {
    name: 'open_context_dashboard',
    title: 'Context Inspector',
    description: 'Open the full-screen Antigravity Context Inspector dashboard (multi-task monitor, activity heatmap, token analytics, accounts, and unlock controls).',
    inputSchema: {
      type: 'object',
      properties: {
        tab: {
          type: 'string',
          description: 'Optional initial section: overview, tasks, analytics, accounts, sessions, system'
        }
      }
    },
    _meta: {
      ui: {
        resourceUri: DASHBOARD_URI
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          {
            type: 'global',
            title: 'Context Inspector'
          }
        ]
      }
    }
  },
  {
    name: 'app_get_tasks',
    title: 'Get Monitored Tasks',
    description: 'Fetch running tasks, completed-unread conversations, step progress, and recent sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionLimit: { type: 'number' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_jump_conversation',
    title: 'Jump To Conversation',
    description: 'Relay a native conversation switch command to the active Antigravity Sidecar UI.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_mark_task_read',
    title: 'Mark Task Read',
    description: 'Mark one or all completed-unread conversations as read in the dashboard monitor.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string' },
        updateTimeMs: { type: 'number' },
        all: { type: 'boolean' },
        items: { type: 'array' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_get_heatmap',
    title: 'Get Activity Heatmap',
    description: 'Fetch 365-day activity heatmap, streaks, peak day, and aggregate summary metrics.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number' },
        force: { type: 'boolean' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_get_global_tokens',
    title: 'Get Global Token Analytics',
    description: 'Fetch token usage, cost estimates, hourly/daily histogram, and model distribution.',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
        force: { type: 'boolean' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_get_session_detail',
    title: 'Get Session Context Detail',
    description: 'Analyze a specific conversation transcript for context window usage, timeline, breakdown, and performance.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_get_accounts_quota',
    title: 'Get Accounts And Quota',
    description: 'Fetch live account quota groups and saved multi-account snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        force: { type: 'boolean' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_account_action',
    title: 'Manage Accounts',
    description: 'Capture, switch, alias, delete saved account snapshots, or restart Antigravity.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        accountId: { type: 'string' },
        alias: { type: 'string' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_unlock_action',
    title: 'Manage Context Unlock',
    description: 'Inspect unlock status (including config paths/contents and per-gate availability), set preset budget, apply the selected options, toggle the command assessor, write AGY_CLI_AUTO_COMPACT_OVERRIDE, or restore backup.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        force: { type: 'boolean' },
        preset: { type: 'string' },
        target: { type: 'string' },
        disabled: { type: 'boolean' },
        contextUnlock: { type: 'boolean' },
        assessor: { type: 'boolean' },
        value: { type: 'string' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_update_action',
    title: 'Manage Plugin Updates',
    description: 'Check GitHub releases or trigger one-click update.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        force: { type: 'boolean' }
      }
    },
    _meta: APP_ONLY_META
  }
];

const DASHBOARD_UI_META = {
  prefersBorder: false,
  csp: {
    resourceDomains: [
      'https://fonts.googleapis.com',
      'https://fonts.gstatic.com'
    ]
  }
};

let cachedHtmlEntry = null;
const warmCache = {
  heatmap: null,
  tasks: null,
  accounts: null,
  unlockStatus: null,
  updatedAt: 0
};
let inFlightWarmup = null;
let lastToolActivityAt = 0;

function readDashboardHtml() {
  const customPath = process.env.AGY_CONTEXT_DASHBOARD_HTML;
  const htmlPath = customPath && fs.existsSync(customPath) ? customPath : DEFAULT_HTML_PATH;
  const htmlMtimeMs = fs.statSync(htmlPath).mtimeMs;
  const hasLogo = fs.existsSync(LOGO_PATH);
  const logoMtimeMs = hasLogo ? fs.statSync(LOGO_PATH).mtimeMs : 0;
  const pluginMtimeMs = fs.existsSync(PLUGIN_JSON_PATH) ? fs.statSync(PLUGIN_JSON_PATH).mtimeMs : 0;

  if (
    cachedHtmlEntry &&
    cachedHtmlEntry.htmlPath === htmlPath &&
    cachedHtmlEntry.htmlMtimeMs === htmlMtimeMs &&
    cachedHtmlEntry.logoMtimeMs === logoMtimeMs &&
    cachedHtmlEntry.pluginMtimeMs === pluginMtimeMs
  ) {
    return cachedHtmlEntry.html;
  }

  let html = fs.readFileSync(htmlPath, 'utf8');
  if (html.includes('__AGY_PLUGIN_VERSION__')) {
    html = html.replaceAll('__AGY_PLUGIN_VERSION__', getLocalVersion());
  }
  if (hasLogo && html.includes('__AGY_LOGO_DATA_URI__')) {
    const svg = fs.readFileSync(LOGO_PATH, 'utf8');
    const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
    html = html.replaceAll('__AGY_LOGO_DATA_URI__', dataUri);
  }
  cachedHtmlEntry = { html, htmlPath, htmlMtimeMs, logoMtimeMs, pluginMtimeMs };
  return html;
}

async function fetchTasksPayload(sessionLimit = 60, { force = false } = {}) {
  const limit = Math.max(1, Math.min(200, Number(sessionLimit) || 60));
  const bridged = await callSidecarApi(
    `/api/tasks?sessionLimit=${limit}${force ? '&force=1' : ''}`,
    { timeoutMs: 3000 }
  );
  if (bridged && Array.isArray(bridged.running)) {
    const data = { ...bridged, viaSidecarBridge: true };
    warmCache.tasks = data;
    return data;
  }
  const data = await getTaskMonitorData({ sessionLimit: limit });
  warmCache.tasks = data;
  return data;
}

async function fetchHeatmapPayload(days = 365, force = false) {
  const spanDays = Math.max(30, Math.min(365, Number(days) || 365));
  const bridged = await callSidecarApi(
    `/api/heatmap?days=${spanDays}${force ? '&force=1' : ''}`,
    { timeoutMs: force ? 12000 : 6000 }
  );
  if (bridged && bridged.summary && Array.isArray(bridged.cells)) {
    const data = { ...bridged, viaSidecarBridge: true };
    if (spanDays >= 365) {
      warmCache.heatmap = data;
    }
    return data;
  }
  const data = await getActivityHeatmapAsync({
    days: spanDays,
    force: Boolean(force)
  });
  if (spanDays >= 365) {
    warmCache.heatmap = data;
  }
  return data;
}

async function fetchAccountsQuotaPayload(force = false) {
  const suffix = force ? '?force=1' : '';
  const [bridgedQuota, bridgedAccounts] = await Promise.all([
    callSidecarApi(`/api/quota${suffix}`, { timeoutMs: 4500 }),
    callSidecarApi(`/api/accounts${suffix}`, { timeoutMs: 3000 })
  ]);
  if (bridgedQuota && bridgedAccounts && Array.isArray(bridgedAccounts.accounts)) {
    const payload = {
      quota: { ...bridgedQuota, viaSidecarBridge: true },
      accounts: bridgedAccounts,
      viaSidecarBridge: true
    };
    warmCache.accounts = payload;
    return payload;
  }

  let quota = bridgedQuota?.available
    ? { ...bridgedQuota, viaSidecarBridge: true }
    : await fetchAccountQuota({ forceRefresh: Boolean(force) }).catch(err => ({
        available: false,
        error: err.message
      }));
  if (!quota?.available) {
    const diskCached = readLiveQuotaCache();
    if (diskCached) {
      quota = diskCached;
    }
  }
  const currentEmail = quota?.account?.email || '';
  const accounts = listAccounts({ currentEmail });
  accounts.weeklyTokenSummary = getCachedWeeklyTokenSummary();
  const payload = { quota, accounts };
  warmCache.accounts = payload;
  return payload;
}

async function fetchUnlockStatusPayload(force = false) {
  const bridged = await callSidecarApi(
    `/api/context/unlock-status${force ? '?force=1' : ''}`,
    { timeoutMs: 3500 }
  );
  if (bridged && 'desktop' in bridged && 'activePreset' in bridged) {
    const data = { ...bridged, viaSidecarBridge: true };
    warmCache.unlockStatus = data;
    return data;
  }
  const data = await getOverallUnlockStatus({ forceRefresh: Boolean(force) });
  warmCache.unlockStatus = data;
  return data;
}

async function refreshWarmSnapshot() {
  if (inFlightWarmup) return inFlightWarmup;
  inFlightWarmup = (async () => {
    try {
      await new Promise(r => setImmediate(r));
      try { readDashboardHtml(); } catch {}

      const bootstrap = await callSidecarApi('/api/dashboard-bootstrap?wait=1&sessionLimit=60', {
        timeoutMs: 9000
      });
      if (bootstrap && (bootstrap.heatmap || bootstrap.tasks || bootstrap.accounts || bootstrap.unlockStatus)) {
        if (bootstrap.heatmap) warmCache.heatmap = { ...bootstrap.heatmap, viaSidecarBridge: true };
        if (bootstrap.tasks) warmCache.tasks = { ...bootstrap.tasks, viaSidecarBridge: true };
        if (bootstrap.accounts) warmCache.accounts = { ...bootstrap.accounts, viaSidecarBridge: true };
        if (bootstrap.unlockStatus) warmCache.unlockStatus = { ...bootstrap.unlockStatus, viaSidecarBridge: true };
        warmCache.updatedAt = Date.now();
        return;
      }

      await fetchHeatmapPayload(365, false).catch(() => null);
      await Promise.all([
        fetchTasksPayload(60).catch(() => null),
        fetchAccountsQuotaPayload(false).catch(() => null)
      ]);
      warmCache.updatedAt = Date.now();
    } finally {
      inFlightWarmup = null;
    }
  })();
  return inFlightWarmup;
}

function toolOk(textSummary, structuredContent) {
  return {
    content: [{ type: 'text', text: textSummary }],
    structuredContent
  };
}

function toolError(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(message || 'Unknown error') }],
    structuredContent: { error: String(message || 'Unknown error') }
  };
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'open_context_dashboard': {
      const version = getLocalVersion();
      const preset = getSavedPreset();
      if (warmCache.updatedAt === 0 || (Date.now() - warmCache.updatedAt > 60000)) {
        const quickBootstrap = await callSidecarApi('/api/dashboard-bootstrap?wait=0&sessionLimit=60', {
          timeoutMs: 250
        });
        if (quickBootstrap && (quickBootstrap.heatmap || quickBootstrap.tasks || quickBootstrap.accounts || quickBootstrap.unlockStatus)) {
          if (quickBootstrap.heatmap) warmCache.heatmap = { ...quickBootstrap.heatmap, viaSidecarBridge: true };
          if (quickBootstrap.tasks) warmCache.tasks = { ...quickBootstrap.tasks, viaSidecarBridge: true };
          if (quickBootstrap.accounts) warmCache.accounts = { ...quickBootstrap.accounts, viaSidecarBridge: true };
          if (quickBootstrap.unlockStatus) warmCache.unlockStatus = { ...quickBootstrap.unlockStatus, viaSidecarBridge: true };
          warmCache.updatedAt = Date.now();
        }
        if (!inFlightWarmup) {
          refreshWarmSnapshot().catch(() => {});
        }
      }
      const tasks = warmCache.tasks;
      const summaryText = tasks?.counts
        ? `Context Inspector v${version} opened: ${tasks.counts.running} running task(s), ${tasks.counts.unread} unread completed conversation(s).`
        : `Context Inspector v${version} dashboard opened.`;
      const payload = {
        initialTab: args.tab || 'overview',
        version,
        preset,
        tasks: tasks || null,
        heatmap: warmCache.heatmap || null,
        accounts: warmCache.accounts || null,
        unlockStatus: warmCache.unlockStatus || null
      };
      if (payload.heatmap && Buffer.byteLength(JSON.stringify(payload), 'utf8') > 512 * 1024) {
        payload.heatmap = null;
      }
      return toolOk(summaryText, payload);
    }

    case 'app_get_tasks': {
      const data = await fetchTasksPayload(args.sessionLimit || 60);
      return toolOk(`Tasks: ${data.counts.running} running, ${data.counts.unread} unread.`, data);
    }

    case 'app_mark_task_read': {
      const reqBody = args.all
        ? { all: true, items: Array.isArray(args.items) ? args.items : [] }
        : { conversationId: args.conversationId, updateTimeMs: args.updateTimeMs };
      let result = await callSidecarApi('/api/tasks/read', { method: 'POST', body: reqBody, timeoutMs: 3000 });
      if (!result) {
        result = args.all
          ? markAllTasksRead(reqBody.items)
          : markTaskRead(args.conversationId, args.updateTimeMs);
      }
      warmCache.tasks = null;
      return toolOk(result.success ? 'Marked read.' : (result.error || 'Failed'), result);
    }

    case 'app_jump_conversation': {
      const conversationId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
      if (!conversationId || !/^[a-zA-Z0-9_-]+$/.test(conversationId)) {
        return toolError('非法的会话 ID');
      }
      const bridged = await callSidecarApi('/api/ui-commands/jump-conversation', {
        method: 'POST',
        body: { conversationId },
        timeoutMs: 2500
      });
      const payload = bridged || { success: false, jumped: false, reason: 'sidecar_unreachable' };
      return toolOk(payload.jumped ? 'Conversation switch dispatched.' : 'Sidecar jump fallback.', payload);
    }

    case 'app_get_heatmap': {
      const data = await fetchHeatmapPayload(args.days || 365, args.force);
      return toolOk(`Heatmap loaded: ${data.summary.totalActiveDays} active days.`, data);
    }

    case 'app_get_global_tokens': {
      const range = args.range || 'today';
      const start = args.start || '';
      const end = args.end || '';
      const force = Boolean(args.force);
      const bridged = await callSidecarApi(
        `/api/global-tokens?range=${encodeURIComponent(range)}&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}${force ? '&force=1' : ''}`,
        { timeoutMs: force ? 12000 : 6000 }
      );
      if (bridged && bridged.totalTokens) {
        return toolOk(`Global tokens (${bridged.range}): ${bridged.totalTokens.compact}`, {
          ...bridged,
          viaSidecarBridge: true
        });
      }
      const data = await analyzeGlobalTokensAsync(range, { start, end, force });
      return toolOk(`Global tokens (${data.range}): ${data.totalTokens.compact}`, data);
    }

    case 'app_get_session_detail': {
      const rawConvId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
      let transcriptPath = null;
      let resolvedId = '';

      if (rawConvId) {
        if (!/^[a-zA-Z0-9_-]+$/.test(rawConvId)) {
          return toolError('非法的会话 ID');
        }
        const exactPath = path.join(APP_DATA_DIR, 'brain', rawConvId, '.system_generated', 'logs', 'transcript.jsonl');
        if (!fs.existsSync(exactPath)) {
          return toolError('未找到该会话的本地上下文日志（transcript.jsonl）');
        }
        transcriptPath = exactPath;
        resolvedId = rawConvId;
      } else {
        transcriptPath = resolveTranscriptPath('');
        if (!transcriptPath) {
          return toolError('未找到该会话的本地上下文日志（transcript.jsonl）');
        }
        resolvedId = transcriptPath.match(/brain[/\\]([^/\\]+)/)?.[1] || '';
      }

      let data = null;
      const bridged = await callSidecarApi(`/api/context?conversationId=${encodeURIComponent(resolvedId)}`, { timeoutMs: 3500 });
      if (bridged && bridged.overview) {
        data = { ...bridged, viaSidecarBridge: true };
      } else {
        data = await analyzeTranscript(transcriptPath, { conversationId: resolvedId });
      }
      const presetInfo = getSavedPreset();
      if (data?.overview) {
        data.overview.activePreset = presetInfo.preset;
        data.overview.targetLimit = presetInfo.targetLimit;
        if (presetInfo.targetLimit) {
          const cur = Number(data.overview.currentTotalContext) || 0;
          const lim = presetInfo.targetLimit;
          data.overview.effectiveLimit = lim;
          data.overview.usagePercent = Math.min(100, Math.round((cur / Math.max(1, lim)) * 1000) / 10);
          data.overview.remainingTokens = Math.max(0, lim - cur);
        }
      }
      return toolOk(`Session ${resolvedId} loaded.`, data);
    }

    case 'app_get_accounts_quota': {
      const payload = await fetchAccountsQuotaPayload(Boolean(args.force));
      return toolOk(`Accounts loaded (${payload.accounts.accounts.length}).`, payload);
    }

    case 'app_account_action': {
      const action = String(args.action || '');
      if (action === 'capture') {
        const bridgedCapture = await callSidecarApi('/api/accounts/capture', { method: 'POST', body: {}, timeoutMs: 6000 });
        if (bridgedCapture && (bridgedCapture.captured || bridgedCapture.accounts)) {
          const bridgedQuota = await callSidecarApi('/api/quota', { timeoutMs: 4000 });
          const email = bridgedQuota?.account?.email || bridgedCapture?.currentEmail || '';
          const accounts = listAccounts({ currentEmail: email });
          accounts.weeklyTokenSummary = getCachedWeeklyTokenSummary();
          warmCache.accounts = null;
          return toolOk(bridgedCapture.captured ? 'Account captured.' : 'Capture failed', {
            ...bridgedCapture,
            accounts,
            quota: bridgedQuota || null,
            viaSidecarBridge: true
          });
        }
        const quota = await fetchAccountQuota({ forceRefresh: true, autoCapture: false }).catch(() => null);
        if (!quota?.available || !quota?.account?.email) {
          return toolOk('Capture failed', {
            captured: false,
            error: quota?.error || '未能识别当前登录账号，请确认 Antigravity 已登录并运行中。'
          });
        }
        const captureStatus = await captureCurrentAccountSnapshotAsync(quota);
        const accounts = listAccounts({ currentEmail: quota.account.email });
        warmCache.accounts = null;
        return toolOk('Account captured.', { ...captureStatus, accounts, quota });
      }
      if (action === 'switch') {
        let result = await callSidecarApi('/api/accounts/switch', {
          method: 'POST',
          body: { accountId: args.accountId },
          timeoutMs: 6000
        });
        if (!result) {
          let quota = await Promise.race([
            fetchAccountQuota({ forceRefresh: true, autoCapture: false }).catch(() => null),
            new Promise(resolve => setTimeout(() => resolve(null), 2500))
          ]);
          if (!quota?.available) {
            const cached = await fetchAccountQuota({ forceRefresh: false, autoCapture: false }).catch(() => null);
            quota = cached?.available ? cached : (readLiveQuotaCache() || null);
          }
          result = await switchAccountAsync(args.accountId, { currentQuota: quota });
        }
        warmCache.accounts = null;
        return toolOk(result.success ? 'Account switched.' : (result.error || 'Switch failed'), result);
      }
      if (action === 'alias') {
        const result = (await callSidecarApi('/api/accounts/alias', {
          method: 'POST',
          body: { accountId: args.accountId, alias: args.alias },
          timeoutMs: 3000
        })) || await updateAccountAliasAsync(args.accountId, args.alias);
        warmCache.accounts = null;
        return toolOk(result.success ? 'Alias updated.' : (result.error || 'Alias update failed'), result);
      }
      if (action === 'delete') {
        const result = (await callSidecarApi('/api/accounts/delete', {
          method: 'POST',
          body: { accountId: args.accountId },
          timeoutMs: 3000
        })) || await deleteAccountAsync(args.accountId);
        warmCache.accounts = null;
        return toolOk(result.success ? 'Account deleted.' : (result.error || 'Delete failed'), result);
      }
      if (action === 'restart') {
        const result = restartAntigravityApp();
        return toolOk(result.success ? 'Restart initiated.' : (result.error || 'Restart failed'), result);
      }
      return toolError(`Unsupported account action: ${action}`);
    }

    case 'app_unlock_action': {
      const action = String(args.action || 'status');
      if (action === 'status') {
        const data = await fetchUnlockStatusPayload(Boolean(args.force));
        return toolOk('Unlock status loaded.', data);
      }
      if (action === 'preset') {
        const result = (await callSidecarApi('/api/context/preset', {
          method: 'POST',
          body: { preset: args.preset || '512k' },
          timeoutMs: 3000
        })) || savePreset(args.preset || '512k');
        warmCache.unlockStatus = null;
        return toolOk('Preset saved.', result);
      }
      if (action === 'unlock') {
        const options = {
          contextUnlock: args.contextUnlock !== false,
          assessor: Boolean(args.assessor),
          preset: args.preset || null
        };
        const result = (await callSidecarApi('/api/context/unlock', {
          method: 'POST',
          body: { target: args.target || 'desktop', ...options },
          timeoutMs: 20000
        })) || await applyUnlock(args.target || 'desktop', options);
        warmCache.unlockStatus = null;
        return toolOk(result.success ? 'Unlock applied.' : (result.message || 'Unlock failed'), result);
      }
      if (action === 'env') {
        const value = args.value == null ? null : String(args.value);
        const result = (await callSidecarApi('/api/context/env', {
          method: 'POST',
          body: { value },
          timeoutMs: 5000
        })) || setAutoCompactOverride(value);
        warmCache.unlockStatus = null;
        return toolOk(result.message || (result.success ? 'Env override written.' : 'Env override failed'), result);
      }
      if (action === 'assessor') {
        const disabled = Boolean(args.disabled);
        const result = (await callSidecarApi('/api/context/assessor', {
          method: 'POST',
          body: { disabled, target: args.target || 'all' },
          timeoutMs: 15000
        })) || await setAssessorDisabled(disabled, args.target || 'all');
        warmCache.unlockStatus = null;
        return toolOk(result.success ? (disabled ? 'Command assessor disabled.' : 'Command assessor restored.') : (result.message || 'Assessor toggle failed'), result);
      }
      if (action === 'restore') {
        const result = (await callSidecarApi('/api/context/restore', {
          method: 'POST',
          body: { target: args.target || 'desktop' },
          timeoutMs: 15000
        })) || await restoreOriginal(args.target || 'desktop');
        warmCache.unlockStatus = null;
        return toolOk(result.success ? 'Backup restored.' : (result.message || 'Restore failed'), result);
      }
      return toolError(`Unsupported unlock action: ${action}`);
    }

    case 'app_update_action': {
      const action = String(args.action || 'check');
      if (action === 'check') {
        const bridged = await callSidecarApi(`/api/update/check${args.force ? '?force=1' : ''}`, { timeoutMs: 5000 });
        const data = bridged?.currentVersion ? { ...bridged, viaSidecarBridge: true } : await checkForUpdates();
        return toolOk(`Current v${data.currentVersion}, latest v${data.latestVersion}`, data);
      }
      if (action === 'apply') {
        const result = await applyOneClickUpdate(() => {}, { allowSelfRespawn: false });
        return toolOk(result.message || 'Update applied.', result);
      }
      return toolError(`Unsupported update action: ${action}`);
    }

    default:
      return toolError(`Unknown tool: ${name}`);
  }
}

function sendResponse(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  sendResponse({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendResponse({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleMessage(msg) {
  let id;
  let isNotification = true;

  try {
    const { id: reqId, method, params } = msg;
    id = reqId;
    isNotification = id === undefined || id === null;

    if (method === 'initialize') {
      const clientVersion = params?.protocolVersion || '2025-03-26';
      sendResult(id, {
        protocolVersion: clientVersion,
        capabilities: {
          tools: {},
          resources: {}
        },
        serverInfo: {
          name: 'agy-context-dashboard',
          version: getLocalVersion()
        }
      });
      return;
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return;
    }

    if (method === 'ping') {
      if (!isNotification) sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      lastToolActivityAt = Date.now();
      const result = await handleToolCall(params?.name, params?.arguments || {});
      sendResult(id, result);
      return;
    }

    if (method === 'resources/list') {
      sendResult(id, {
        resources: [
          {
            uri: DASHBOARD_URI,
            name: 'Context Inspector Dashboard',
            description: 'Antigravity Context Inspector full-screen dashboard UI',
            mimeType: DASHBOARD_MIME,
            _meta: {
              ui: DASHBOARD_UI_META
            }
          }
        ]
      });
      return;
    }

    if (method === 'resources/read') {
      lastToolActivityAt = Date.now();
      const uri = params?.uri;
      if (uri !== DASHBOARD_URI) {
        sendError(id, -32602, `Unknown resource URI: ${uri}`);
        return;
      }
      const html = readDashboardHtml();
      sendResult(id, {
        contents: [
          {
            uri: DASHBOARD_URI,
            mimeType: DASHBOARD_MIME,
            text: html,
            _meta: {
              ui: DASHBOARD_UI_META
            }
          }
        ]
      });
      return;
    }

    if (!isNotification) {
      sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (!isNotification) {
      sendError(id, -32603, err?.message || 'Internal server error');
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  handleMessage(parsed).catch(() => {});
});

const warmupTimer = setTimeout(() => {
  refreshWarmSnapshot().catch(() => {});
}, 600);
warmupTimer.unref();

// Refresh warm cache only while the dashboard has been active recently (zero idle polling)
const warmRefreshInterval = setInterval(() => {
  if (lastToolActivityAt > 0 && Date.now() - lastToolActivityAt < 5 * 60 * 1000) {
    refreshWarmSnapshot().catch(() => {});
  }
}, 180000);
warmRefreshInterval.unref();

const flushOnExit = () => {
  try { flushDiskTokenIndexSync(); } catch {}
};
process.on('exit', flushOnExit);
process.on('SIGINT', () => { flushOnExit(); process.exit(0); });
process.on('SIGTERM', () => { flushOnExit(); process.exit(0); });
