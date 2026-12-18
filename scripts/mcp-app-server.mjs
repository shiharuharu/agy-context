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
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

function hasNativeSqlite() {
  try {
    const req = createRequire(import.meta.url);
    const mod = req('node:sqlite');
    return Boolean(mod && mod.DatabaseSync);
  } catch {
    return false;
  }
}

function parseSemverTuple(verDirName) {
  const m = String(verDirName || '').match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isModernNodeTuple(t) {
  if (!t) return false;
  return t[0] > 22 || (t[0] === 22 && t[1] >= 13);
}

function findModernRuntimeCandidate() {
  const candidates = [];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const cmdPath = path.join(appData, 'Antigravity', 'bin', 'agy-node.cmd');
    if (fs.existsSync(cmdPath)) {
      try {
        const text = fs.readFileSync(cmdPath, 'utf8');
        const m = text.match(/"([^"]+Antigravity\.exe)"/i);
        if (m && fs.existsSync(m[1])) {
          candidates.push({ bin: m[1], isElectron: true });
        }
      } catch {}
    }
    const defaultExe = path.join(localApp, 'Programs', 'antigravity', 'Antigravity.exe');
    if (fs.existsSync(defaultExe)) {
      candidates.push({ bin: defaultExe, isElectron: true });
    }
  } else if (process.platform === 'darwin') {
    const macExe = '/Applications/Antigravity.app/Contents/MacOS/Antigravity';
    if (fs.existsSync(macExe)) candidates.push({ bin: macExe, isElectron: true });
  } else {
    for (const p of ['/usr/bin/antigravity', '/opt/Antigravity/antigravity', path.join(os.homedir(), '.local/bin/antigravity')]) {
      if (fs.existsSync(p)) candidates.push({ bin: p, isElectron: true });
    }
  }

  // Fallback: probe sibling NVM Node >= 22.13 installs (e.g. when default global NVM is Node 16)
  const nvmRoots = new Set();
  const siblingRoot = process.platform === 'win32'
    ? path.dirname(path.dirname(process.execPath))
    : path.dirname(path.dirname(path.dirname(process.execPath)));
  if (siblingRoot) nvmRoots.add(siblingRoot);
  if (process.env.NVM_HOME) nvmRoots.add(process.env.NVM_HOME);
  if (process.env.NVM_DIR) nvmRoots.add(path.join(process.env.NVM_DIR, 'versions', 'node'));
  for (const installsRoot of nvmRoots) {
    try {
      if (!fs.existsSync(installsRoot)) continue;
      const dirs = fs.readdirSync(installsRoot, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => ({ name: d.name, ver: parseSemverTuple(d.name) }))
        .filter(d => isModernNodeTuple(d.ver))
        .sort((a, b) => (b.ver[0] - a.ver[0]) || (b.ver[1] - a.ver[1]) || (b.ver[2] - a.ver[2]));
      for (const d of dirs) {
        const exe = process.platform === 'win32'
          ? path.join(installsRoot, d.name, 'node.exe')
          : path.join(installsRoot, d.name, 'bin', 'node');
        if (fs.existsSync(exe)) candidates.push({ bin: exe, isElectron: false });
      }
    } catch {}
  }

  return candidates[0] || null;
}

if (!hasNativeSqlite() && !process.env.AGY_MCP_REEXEC) {
  const candidate = findModernRuntimeCandidate();
  if (candidate) {
    const env = { ...process.env, AGY_MCP_REEXEC: '1' };
    if (candidate.isElectron) env.ELECTRON_RUN_AS_NODE = '1';
    else env.NODE_NO_WARNINGS = '1';

    const child = spawn(candidate.bin, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
      stdio: 'inherit',
      windowsHide: true,
      env
    });

    const forwardSignal = (sig) => {
      try { child.kill(sig); } catch {}
    };
    process.on('SIGINT', () => forwardSignal('SIGINT'));
    process.on('SIGTERM', () => forwardSignal('SIGTERM'));

    const exitCode = await new Promise((resolve) => {
      child.on('exit', (code) => resolve(typeof code === 'number' ? code : 0));
      child.on('error', () => resolve(1));
    });
    process.exit(exitCode);
  }
}

const [
  {
    analyzeTranscript,
    analyzeGlobalTokensAsync,
    resolveTranscriptPath,
    getCachedWeeklyTokenSummary,
    flushDiskTokenIndexSync
  },
  {
    getTaskMonitorData,
    markTaskRead,
    markAllTasksRead,
    getActivityHeatmapAsync,
    getConversationTelemetryByIds,
    listKnownWorkspaces
  },
  {
    resolveWorkspaceRoot,
    getBoardState,
    createTask,
    decomposeTasks,
    updateTask,
    approveTask,
    rejectTask,
    requeueTask,
    deleteTask,
    assignSubagent,
    addComment,
    addAttachment,
    getTaskDetail,
    setBoardMode,
    pollOrchestrator,
    getProductTree,
    saveProductTree,
    spawnEpicFromFeature
  },
  {
    fetchAccountQuota,
    listAccounts,
    captureCurrentAccountSnapshotAsync,
    switchAccountAsync,
    updateAccountAliasAsync,
    deleteAccountAsync,
    restartAntigravityApp,
    readLiveQuotaCache
  },
  { callSidecarApi },
  { getGoogleFontsCssForHtml },
  {
    getOverallUnlockStatus,
    applyUnlock,
    restoreOriginal,
    savePreset,
    getSavedPreset,
    setAssessorDisabled,
    setAutoCompactOverride
  },
  {
    checkForUpdates,
    applyOneClickUpdate,
    getLocalVersion
  }
] = await Promise.all([
  import('./context-analyzer.mjs'),
  import('./task-monitor.mjs'),
  import('./orchestrator-engine.mjs'),
  import('./account-manager.mjs'),
  import('./sidecar-bridge.mjs'),
  import('./font-cache.mjs'),
  import('./context-unlocker.mjs'),
  import('./updater.mjs')
]);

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
          description: 'Optional initial section: overview, tasks, orchestrator, dag, analytics, accounts, sessions, system'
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
  },
  {
    name: 'app_orch_get_board',
    title: 'Get Orchestration Board',
    description: 'Fetch project-scoped orchestration tasks, DAG metadata, reconciled live telemetry, and workspace selector info.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
        sinceVersion: { type: 'number' },
        sinceTelemetrySig: { type: 'string' },
        includeArchived: { type: 'boolean' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_orch_mutate_task',
    title: 'Mutate Orchestration Task',
    description: 'Create, update, move, approve, reject, requeue, delete, comment, attach image, or configure mode on orchestration board.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
        action: { type: 'string' },
        taskId: { type: 'string' },
        status: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        taskType: { type: 'string' },
        priority: { type: 'string' },
        size: { type: 'string' },
        modelHint: { type: 'string' },
        dependsOn: { type: 'array' },
        scope: { type: 'array' },
        verificationCmd: { type: 'string' },
        acceptanceCriteria: { type: 'string' },
        planMd: { type: 'string' },
        walkthroughMd: { type: 'string' },
        followups: { type: 'array' },
        parentId: { type: 'string' },
        mode: { type: 'string' },
        maxConcurrency: { type: 'number' },
        kind: { type: 'string' },
        body: { type: 'string' },
        author: { type: 'string' },
        filename: { type: 'string' },
        mimeType: { type: 'string' },
        base64Data: { type: 'string' },
        reason: { type: 'string' },
        note: { type: 'string' },
        followupIndex: { type: 'number' },
        force: { type: 'boolean' },
        includeArchived: { type: 'boolean' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'app_orch_product_tree',
    title: 'Manage Product Tree',
    description: 'Read, update, or spawn Epics from <workspaceRoot>/.agents/product.yaml.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
        action: { type: 'string' },
        tree: { type: 'object' },
        rawYaml: { type: 'string' },
        featureId: { type: 'string' }
      }
    },
    _meta: APP_ONLY_META
  },
  {
    name: 'orch_poll',
    title: 'Poll Orchestrator Queue',
    description: 'Poll project orchestration board for runnable parallel_batch (enforces DAG deps, verification gate, scope locks, and large/migration serialization), running tasks, and pending reviews.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string', description: 'Target project workspace directory (auto-resolved if omitted)' }
      }
    }
  },
  {
    name: 'orch_decompose',
    title: 'Decompose Epic & Subtasks',
    description: 'Batch-create an Epic and subtasks with cycle detection, verification gate validation, and automatic UI design->impl chain split.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
        parentId: { type: 'string' },
        epic: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            priority: { type: 'string' },
            scope: { type: 'array', items: { type: 'string' } },
            verificationCmd: { type: 'string' },
            acceptanceCriteria: { type: 'string' },
            planMd: { type: 'string' }
          }
        },
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              tempId: { type: 'string' },
              title: { type: 'string' },
              description: { type: 'string' },
              taskType: { type: 'string' },
              isUi: { type: 'boolean' },
              priority: { type: 'string' },
              size: { type: 'string' },
              modelHint: { type: 'string' },
              dependsOn: { type: 'array', items: { type: 'string' } },
              scope: { type: 'array', items: { type: 'string' } },
              verificationCmd: { type: 'string' },
              acceptanceCriteria: { type: 'string' },
              planMd: { type: 'string' },
              worktreeBranch: { type: 'string' }
            }
          }
        }
      },
      required: ['tasks']
    }
  },
  {
    name: 'orch_update',
    title: 'Update Orchestrator Task',
    description: 'Update task status, plan, walkthrough, up to 3 follow-up suggestions, or scope. In supervised mode, marking done transitions to review with locked scope until user approval.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
        taskId: { type: 'string' },
        status: { type: 'string', description: 'todo | in_progress | review | done | archived' },
        title: { type: 'string' },
        description: { type: 'string' },
        priority: { type: 'string' },
        size: { type: 'string' },
        modelHint: { type: 'string' },
        dependsOn: { type: 'array', items: { type: 'string' } },
        scope: { type: 'array', items: { type: 'string' } },
        verificationCmd: { type: 'string' },
        acceptanceCriteria: { type: 'string' },
        planMd: { type: 'string' },
        walkthroughMd: { type: 'string' },
        followups: { type: 'array' }
      },
      required: ['taskId']
    }
  },
  {
    name: 'orch_comment',
    title: 'Comment On Orchestrator Task',
    description: 'Append a structured comment (plan, walkthrough, question, permission, note) to an orchestration task.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
        taskId: { type: 'string' },
        kind: { type: 'string', description: 'plan | walkthrough | question | permission | note' },
        author: { type: 'string' },
        body: { type: 'string' }
      },
      required: ['taskId', 'body']
    }
  },
  {
    name: 'orch_assign_subagent',
    title: 'Assign Subagent To Task',
    description: 'Bind an Antigravity subagent conversationId to a task for live telemetry reconciliation and one-click session jump.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
        taskId: { type: 'string' },
        subagentId: { type: 'string' },
        role: { type: 'string' },
        worktreeBranch: { type: 'string' },
        startRunning: { type: 'boolean' }
      },
      required: ['taskId', 'subagentId']
    }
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
  const { css: fontsCss, mtimeMs: fontsMtimeMs } = getGoogleFontsCssForHtml();

  if (
    cachedHtmlEntry &&
    cachedHtmlEntry.htmlPath === htmlPath &&
    cachedHtmlEntry.htmlMtimeMs === htmlMtimeMs &&
    cachedHtmlEntry.logoMtimeMs === logoMtimeMs &&
    cachedHtmlEntry.pluginMtimeMs === pluginMtimeMs &&
    cachedHtmlEntry.fontsMtimeMs === fontsMtimeMs
  ) {
    return cachedHtmlEntry.html;
  }

  let html = fs.readFileSync(htmlPath, 'utf8');
  if (html.includes('/* __AGY_GOOGLE_FONTS_CSS__ */')) {
    html = html.replace('/* __AGY_GOOGLE_FONTS_CSS__ */', () => fontsCss);
  }
  if (html.includes('__AGY_PLUGIN_VERSION__')) {
    html = html.replaceAll('__AGY_PLUGIN_VERSION__', getLocalVersion());
  }
  if (hasLogo && html.includes('__AGY_LOGO_DATA_URI__')) {
    const svg = fs.readFileSync(LOGO_PATH, 'utf8');
    const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
    html = html.replaceAll('__AGY_LOGO_DATA_URI__', dataUri);
  }
  cachedHtmlEntry = { html, htmlPath, htmlMtimeMs, logoMtimeMs, pluginMtimeMs, fontsMtimeMs };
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

function buildCompactOrchSummary(workspaceRoot = '') {
  try {
    const root = resolveWorkspaceRoot(workspaceRoot);
    const board = getBoardState(root, { includeArchived: false });
    const epics = (board.epics || []).map(e => {
      const children = (board.tasks || []).filter(t => t.parentId === e.id);
      const total = children.length;
      const done = children.filter(c => c.status === 'done' || c.status === 'archived').length;
      return {
        id: e.id,
        title: e.title,
        status: e.status,
        total,
        done,
        running: children.filter(c => c.status === 'in_progress').length,
        review: children.filter(c => c.status === 'review').length
      };
    });
    const activeEpic = epics.find(e => e.status !== 'done') || epics[0] || null;
    return {
      exists: board.exists,
      workspaceRoot: board.workspaceRoot,
      workspaceName: board.workspaceName,
      mode: board.mode,
      counts: board.counts,
      activeEpic
    };
  } catch {
    return null;
  }
}

const STATIC_TELEMETRY_CACHE_MAX = 200;
const STATIC_TELEMETRY_STATUSES = new Set(['done', 'review', 'archived']);
const staticTelemetryCache = new Map(); // subagentId -> { updatedAt, telemetry }
const BOARD_FAST_PATH_CACHE_MAX = 50;
const BOARD_FAST_PATH_TTL_MS = 5 * 60 * 1000;
const boardFastPathCache = new Map(); // `${root}::${includeArchived ? 1 : 0}` -> { version, hasLiveTelemetryTasks, telemetrySig, staticSubIds, cachedAt }

function setStaticTelemetryCache(subagentId, updatedAt, telemetry) {
  if (!subagentId) return;
  if (staticTelemetryCache.has(subagentId)) {
    staticTelemetryCache.delete(subagentId);
  }
  staticTelemetryCache.set(subagentId, { updatedAt, telemetry });
  while (staticTelemetryCache.size > STATIC_TELEMETRY_CACHE_MAX) {
    const oldestKey = staticTelemetryCache.keys().next().value;
    staticTelemetryCache.delete(oldestKey);
  }
}

function setBoardFastPathCache(cacheKey, entry) {
  if (boardFastPathCache.has(cacheKey)) {
    boardFastPathCache.delete(cacheKey);
  }
  boardFastPathCache.set(cacheKey, entry);
  while (boardFastPathCache.size > BOARD_FAST_PATH_CACHE_MAX) {
    const oldestKey = boardFastPathCache.keys().next().value;
    boardFastPathCache.delete(oldestKey);
  }
}

function normalizeTaskTelemetry(tele) {
  if (!tele) {
    return {
      found: false,
      isRunning: false,
      isKilled: false,
      stepCount: 0,
      lastModifiedMs: 0,
      subagentTotal: 0,
      subagentRunning: 0,
      estimatedCostFormatted: '',
      costDetail: null,
      focus: '',
      latestActivity: '',
      currentModel: '',
      latestContextTokens: 0,
      steps: [],
      stepsDone: 0,
      stepsTotal: 0,
      progressPercent: null
    };
  }
  return {
    found: Boolean(tele.found),
    isRunning: Boolean(tele.isRunning),
    isKilled: Boolean(tele.isKilled),
    stepCount: tele.stepCount || 0,
    lastModifiedMs: tele.lastModifiedMs || 0,
    subagentTotal: tele.subagentTotal || 0,
    subagentRunning: tele.subagentRunning || 0,
    estimatedCostFormatted: tele.estimatedCostFormatted || '',
    costDetail: tele.costDetail || null,
    focus: tele.progress?.focus || '',
    latestActivity: tele.progress?.latestActivity || '',
    currentModel: tele.progress?.currentModel || '',
    latestContextTokens: tele.progress?.latestContextTokens || 0,
    steps: tele.progress?.steps || [],
    stepsDone: tele.progress?.stepsDone || 0,
    stepsTotal: tele.progress?.stepsTotal || 0,
    progressPercent: tele.progress?.progressPercent ?? null
  };
}

async function buildReconciledOrchBoard({ workspaceRoot = '', sinceVersion = null, sinceTelemetrySig = '', includeArchived = false } = {}) {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const incArchived = Boolean(includeArchived);
  const hasSinceVersion = sinceVersion !== null && sinceVersion !== undefined;
  const sinceVerNum = hasSinceVersion ? Number(sinceVersion) : null;
  const cacheKey = `${root}::${incArchived ? 1 : 0}`;
  const nowMs = Date.now();

  let fullBoard = null;
  if (hasSinceVersion) {
    const fastEntry = boardFastPathCache.get(cacheKey);
    if (
      fastEntry &&
      fastEntry.version === sinceVerNum &&
      !fastEntry.hasLiveTelemetryTasks &&
      String(sinceTelemetrySig || '') === fastEntry.telemetrySig &&
      (nowMs - fastEntry.cachedAt) < BOARD_FAST_PATH_TTL_MS &&
      fastEntry.staticSubIds.every(id => staticTelemetryCache.has(id))
    ) {
      const probe = getBoardState(root, { sinceVersion: sinceVerNum, includeArchived: incArchived });
      if (probe.unchanged) {
        return {
          unchanged: true,
          version: probe.version,
          telemetrySig: fastEntry.telemetrySig,
          workspaceRoot: probe.workspaceRoot
        };
      }
      fullBoard = probe;
    }
  }

  if (!fullBoard) {
    fullBoard = getBoardState(root, { includeArchived: incArchived });
  }

  const allTasks = [...(fullBoard.tasks || []), ...(fullBoard.archivedTasks || [])];
  const activeSubIds = new Set();
  const idsToQuery = new Set();

  for (const t of allTasks) {
    if (!t.subagentId) continue;
    if (t.status === 'in_progress') {
      activeSubIds.add(t.subagentId);
      staticTelemetryCache.delete(t.subagentId);
      idsToQuery.add(t.subagentId);
    } else if (!STATIC_TELEMETRY_STATUSES.has(t.status)) {
      activeSubIds.add(t.subagentId);
      idsToQuery.add(t.subagentId);
    } else {
      const cachedTele = staticTelemetryCache.get(t.subagentId);
      if (!cachedTele || cachedTele.updatedAt !== t.updatedAt) {
        idsToQuery.add(t.subagentId);
      }
    }
  }

  const teleMap = idsToQuery.size > 0
    ? await getConversationTelemetryByIds(Array.from(idsToQuery))
    : new Map();
  const ZOMBIE_IDLE_MS = 2 * 60 * 1000;

  const enrichList = (list) => list.map(t => {
    if (!t.subagentId) return { ...t, telemetry: null, zombieAlert: false, zombieReason: '' };
    let telemetry;
    if (teleMap.has(t.subagentId) || idsToQuery.has(t.subagentId)) {
      telemetry = normalizeTaskTelemetry(teleMap.get(t.subagentId));
      if (
        STATIC_TELEMETRY_STATUSES.has(t.status) &&
        !activeSubIds.has(t.subagentId) &&
        !telemetry.isRunning &&
        telemetry.subagentRunning === 0
      ) {
        setStaticTelemetryCache(t.subagentId, t.updatedAt, telemetry);
      }
    } else {
      telemetry = staticTelemetryCache.get(t.subagentId)?.telemetry || normalizeTaskTelemetry(null);
    }

    const refTime = telemetry.lastModifiedMs > 0 ? telemetry.lastModifiedMs : (t.updatedAt || nowMs);
    const idleMs = Math.max(0, nowMs - refTime);
    const zombieAlert = t.status === 'in_progress'
      && !telemetry.isRunning
      && telemetry.subagentRunning === 0
      && (telemetry.isKilled || idleMs > ZOMBIE_IDLE_MS);
    const zombieReason = zombieAlert
      ? (telemetry.isKilled ? '子代理会话已终止' : '对应会话已停止超过 2 分钟且无子代理运行')
      : '';
    return { ...t, telemetry, zombieAlert, zombieReason };
  });

  const tasks = enrichList(fullBoard.tasks || []);
  const archivedTasks = enrichList(fullBoard.archivedTasks || []);
  const telemetrySig = tasks
    .filter(t => t.subagentId)
    .map(t => `${t.id}:${t.telemetry?.isRunning ? 1 : 0}:${t.telemetry?.stepsDone || 0}/${t.telemetry?.stepsTotal || 0}:${t.telemetry?.latestContextTokens || 0}:${t.telemetry?.currentModel || ''}:${t.telemetry?.estimatedCostFormatted || ''}:${t.zombieAlert ? 1 : 0}:${t.telemetry?.focus || ''}`)
    .join('|');

  const enrichedAll = [...tasks, ...archivedTasks];
  const hasLiveTelemetryTasks = enrichedAll.some(t =>
    t.status === 'in_progress'
    || (t.subagentId && (!STATIC_TELEMETRY_STATUSES.has(t.status) || !staticTelemetryCache.has(t.subagentId)))
  );
  const staticSubIds = Array.from(new Set(
    enrichedAll
      .filter(t => t.subagentId && STATIC_TELEMETRY_STATUSES.has(t.status) && staticTelemetryCache.has(t.subagentId))
      .map(t => t.subagentId)
  ));
  setBoardFastPathCache(cacheKey, {
    version: fullBoard.version,
    hasLiveTelemetryTasks,
    telemetrySig,
    staticSubIds,
    cachedAt: nowMs
  });

  if (
    hasSinceVersion &&
    sinceVerNum === fullBoard.version &&
    String(sinceTelemetrySig || '') === telemetrySig
  ) {
    return {
      unchanged: true,
      version: fullBoard.version,
      telemetrySig,
      workspaceRoot: fullBoard.workspaceRoot
    };
  }

  let productSummary = null;
  try {
    const pt = getProductTree(root);
    productSummary = { exists: pt.exists, product: pt.tree.product, stats: pt.stats };
  } catch {}

  return {
    ...fullBoard,
    unchanged: false,
    telemetrySig,
    tasks,
    archivedTasks,
    zombieCount: tasks.filter(t => t.zombieAlert).length,
    knownWorkspaces: listKnownWorkspaces(12),
    productSummary
  };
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
      const orchSummary = buildCompactOrchSummary();
      const summaryText = tasks?.counts
        ? `Context Inspector v${version} opened: ${tasks.counts.running} running task(s), ${tasks.counts.unread} unread completed conversation(s).`
        : `Context Inspector v${version} dashboard opened.`;
      const payload = {
        initialTab: args.tab || 'overview',
        version,
        preset,
        tasks: tasks ? { ...tasks, orchSummary } : null,
        orchSummary,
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
      const orchSummary = buildCompactOrchSummary();
      return toolOk(`Tasks: ${data.counts.running} running, ${data.counts.unread} unread.`, {
        ...data,
        orchSummary
      });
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

    case 'app_orch_get_board': {
      try {
        const data = await buildReconciledOrchBoard({
          workspaceRoot: args.workspaceRoot || '',
          sinceVersion: args.sinceVersion ?? null,
          sinceTelemetrySig: args.sinceTelemetrySig || '',
          includeArchived: Boolean(args.includeArchived)
        });
        const msg = data.unchanged
          ? `Board unchanged at rev ${data.version}.`
          : `Orchestration board rev ${data.version}: ${data.counts?.total || 0} active tasks.`;
        return toolOk(msg, data);
      } catch (err) {
        return toolError(err.message);
      }
    }

    case 'app_orch_mutate_task': {
      try {
        const action = String(args.action || '');
        const ws = args.workspaceRoot || '';
        let result = null;
        switch (action) {
          case 'create':
            result = { task: createTask(ws, { ...args, author: args.author || 'user' }) };
            break;
          case 'update':
          case 'move':
            result = updateTask(ws, args.taskId, args, { author: args.author || 'user', approvedByUser: Boolean(args.force) });
            break;
          case 'approve':
            result = { task: approveTask(ws, args.taskId, { note: args.note || '' }) };
            break;
          case 'reject':
            result = { task: rejectTask(ws, args.taskId, { reason: args.reason || '', targetStatus: args.status || 'todo' }) };
            break;
          case 'requeue':
            result = { task: requeueTask(ws, args.taskId) };
            break;
          case 'delete':
            result = deleteTask(ws, args.taskId);
            break;
          case 'add_comment':
            result = { task: addComment(ws, { taskId: args.taskId, kind: args.kind || 'note', author: args.author || 'user', body: args.body }) };
            break;
          case 'add_attachment':
            result = { task: addAttachment(ws, { taskId: args.taskId, filename: args.filename, mimeType: args.mimeType, base64Data: args.base64Data }) };
            break;
          case 'get_detail':
            result = { task: getTaskDetail(ws, args.taskId) };
            return toolOk('Task detail loaded.', result);
          case 'set_mode':
            result = setBoardMode(ws, { mode: args.mode, maxConcurrency: args.maxConcurrency });
            break;
          case 'create_from_followup': {
            const parentTask = getTaskDetail(ws, args.taskId);
            const idx = Number(args.followupIndex);
            const item = (parentTask.followups || [])[idx] || {};
            const title = String(args.title || item.title || '').trim();
            if (!title) return toolError('未找到有效的后续任务建议');
            result = {
              task: createTask(ws, {
                parentId: parentTask.parentId || parentTask.id,
                title,
                description: item.description || `源自任务 ${parentTask.id} 的后续建议`,
                taskType: item.taskType || 'feature',
                priority: item.priority || 'P2',
                scope: item.scope || parentTask.scope || [],
                verificationCmd: item.verificationCmd || '',
                acceptanceCriteria: item.acceptanceCriteria || `完成 ${title}`,
                dependsOn: [parentTask.id],
                author: 'user'
              })
            };
            break;
          }
          default:
            return toolError(`Unsupported app_orch_mutate_task action: ${action}`);
        }
        const board = await buildReconciledOrchBoard({
          workspaceRoot: ws,
          includeArchived: Boolean(args.includeArchived) || action === 'delete'
        });
        return toolOk(`Mutation ${action} completed.`, { ...result, board });
      } catch (err) {
        return toolError(err.message);
      }
    }

    case 'app_orch_product_tree': {
      try {
        const action = String(args.action || 'get');
        const ws = args.workspaceRoot || '';
        if (action === 'get') {
          const data = getProductTree(ws);
          return toolOk(`Product tree loaded (${data.stats.total} features).`, data);
        }
        if (action === 'save') {
          const data = saveProductTree(ws, { tree: args.tree, rawYaml: args.rawYaml });
          return toolOk('Product tree saved to product.yaml.', data);
        }
        if (action === 'spawn_epic') {
          const res = spawnEpicFromFeature(ws, args.featureId);
          const board = await buildReconciledOrchBoard({ workspaceRoot: ws, includeArchived: true });
          return toolOk(res.alreadyLinked ? `Already linked to ${res.epicId}` : `Created Epic ${res.epicId}`, { ...res, board });
        }
        return toolError(`Unsupported product tree action: ${action}`);
      } catch (err) {
        return toolError(err.message);
      }
    }

    case 'orch_poll': {
      try {
        const data = pollOrchestrator(args.workspaceRoot || '');
        const summary = `Mode=${data.mode}, parallelBatch=${data.parallelBatch.length}, inProgress=${data.inProgress.length}, reviewPending=${data.reviewPending.length}`;
        return toolOk(summary, data);
      } catch (err) {
        return toolError(err.message);
      }
    }

    case 'orch_decompose': {
      try {
        const data = decomposeTasks(args.workspaceRoot || '', {
          epic: args.epic,
          tasks: args.tasks,
          parentId: args.parentId || ''
        });
        return toolOk(`Decomposed ${data.createdIds.length} task(s): ${data.createdIds.join(', ')}`, data);
      } catch (err) {
        return toolError(err.message);
      }
    }

    case 'orch_update': {
      try {
        const { force: _ignoredForce, ...safePatch } = args || {};
        const res = updateTask(args.workspaceRoot || '', args.taskId, safePatch, { author: args.author || 'agent' });
        const msg = res.heldForReview
          ? `Task ${args.taskId} held at review (supervised mode, scope locked pending user approval).`
          : `Task ${args.taskId} updated to ${res.task.status}.`;
        return toolOk(msg, res);
      } catch (err) {
        return toolError(err.message);
      }
    }

    case 'orch_comment': {
      try {
        const task = addComment(args.workspaceRoot || '', {
          taskId: args.taskId,
          kind: args.kind || 'note',
          author: args.author || 'agent',
          body: args.body
        });
        return toolOk(`Comment (${args.kind || 'note'}) added to ${args.taskId}.`, { task });
      } catch (err) {
        return toolError(err.message);
      }
    }

    case 'orch_assign_subagent': {
      try {
        const res = assignSubagent(args.workspaceRoot || '', {
          taskId: args.taskId,
          subagentId: args.subagentId,
          role: args.role || '',
          worktreeBranch: args.worktreeBranch || 'branch',
          startRunning: args.startRunning !== false
        });
        return toolOk(`Assigned subagent ${args.subagentId} to ${args.taskId}.`, res);
      } catch (err) {
        return toolError(err.message);
      }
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

// Pre-warm Google Fonts CSS disk cache in background if missing/expired (non-blocking)
getGoogleFontsCssForHtml();

// Delay initial warm snapshot slightly so Sidecar finishes listening first and we reuse its cache
const warmupTimer = setTimeout(() => {
  refreshWarmSnapshot().catch(() => {});
}, 1800);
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
