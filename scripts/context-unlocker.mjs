/**
 * @fileoverview Context Window Unlocker & Preset Manager for Antigravity (agy-context)
 * Bridges agy-patch.py to detect, unlock, version-safely restore, and configure context window presets
 * across macOS, Linux, and Windows. Also toggles the optional "Gate S" patch that keeps the
 * Jetski command assessor (background safety monitors) disabled.
 * @author q1u
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import cp from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, '..');
export const AGY_PATCH_PY = path.join(__dirname, 'agy-patch.py');

// Configuration & version-bound backup directory for agy-context plugin
const USER_CONFIG_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-context');
const CONFIG_FILE = path.join(USER_CONFIG_DIR, 'context-settings.json');
const BACKUPS_DIR = path.join(USER_CONFIG_DIR, 'backups');
const BACKUP_META_FILE = path.join(BACKUPS_DIR, 'backup-meta.json');

// Supported presets and their nominal/effective token budget
export const PRESET_LIMITS = {
  '900k': 900000,  // 900K token budget
  '512k': 512000,  // 512K token budget
  '256k': 256000   // 256K nominal official clamp limit
};

let cachedPythonCmd = null;
let inFlightPythonPromise = null;
let targetBinariesCache = null;
const appVersionCache = new Map();
const unlockInspectCache = new Map();

export function clearUnlockCaches() {
  targetBinariesCache = null;
  appVersionCache.clear();
  unlockInspectCache.clear();
}

function getPythonCandidates() {
  const isWin = process.platform === 'win32';
  const candidates = [];

  if (isWin) {
    candidates.push(
      path.join(os.homedir(), '.local', 'bin', 'python3.12.exe'),
      path.join(os.homedir(), '.local', 'bin', 'python3.exe'),
      path.join(os.homedir(), '.local', 'bin', 'python.exe')
    );
    if (process.env.LOCALAPPDATA) {
      candidates.push(
        path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python313', 'python.exe'),
        path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'python.exe'),
        path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python311', 'python.exe'),
        path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python310', 'python.exe')
      );
    }
  }

  candidates.push('python3', 'python', 'py', 'python3.12');
  return candidates;
}

function execFileTextAsync(cmd, args, timeout = 3000) {
  return new Promise((resolve) => {
    cp.execFile(cmd, args, {
      timeout,
      encoding: 'utf8',
      windowsHide: true
    }, (err, stdout, stderr) => {
      if (err) {
        resolve('');
        return;
      }
      resolve(`${stdout || ''}\n${stderr || ''}`.trim());
    });
  });
}

function getBinaryStatSig(filePath) {
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

/**
 * Resolves an active, working Python 3 executable across platforms.
 * Handles Windows Store app execution aliases, py launcher, and custom installation paths.
 * @returns {string} Executable command or absolute path
 */
export function resolvePython() {
  if (cachedPythonCmd) return cachedPythonCmd;

  const isWin = process.platform === 'win32';
  for (const cmd of getPythonCandidates()) {
    try {
      if (cmd.includes(path.sep) && !fs.existsSync(cmd)) continue;
      const res = cp.execFileSync(cmd, ['--version'], {
        timeout: 2500,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      if (res && res.includes('Python')) {
        cachedPythonCmd = cmd;
        return cmd;
      }
    } catch (e) {}
  }

  cachedPythonCmd = isWin ? 'python' : 'python3';
  return cachedPythonCmd;
}

export async function resolvePythonAsync() {
  if (cachedPythonCmd) return cachedPythonCmd;
  if (inFlightPythonPromise) return inFlightPythonPromise;

  const isWin = process.platform === 'win32';
  inFlightPythonPromise = (async () => {
    for (const cmd of getPythonCandidates()) {
      if (cmd.includes(path.sep) && !fs.existsSync(cmd)) continue;
      const out = await execFileTextAsync(cmd, ['--version'], 2500);
      if (out && out.includes('Python')) {
        cachedPythonCmd = cmd;
        return cmd;
      }
    }
    cachedPythonCmd = isWin ? 'python' : 'python3';
    return cachedPythonCmd;
  })();

  try {
    return await inFlightPythonPromise;
  } finally {
    inFlightPythonPromise = null;
  }
}

/**
 * Classifies the code signature of a macOS binary.
 * Official Antigravity / agy builds carry a Google TeamIdentifier; any file we rewrote is
 * re-signed ad-hoc (`codesign --sign -`), which shows up as `Signature=adhoc` /
 * `TeamIdentifier=not set`. Restoring the original prologue bytes alone (e.g. toggling
 * Gate S off) therefore does NOT bring the vendor signature back.
 * @param {string} filePath
 * @returns {'official'|'adhoc'|'unsigned'|'unknown'}
 */
export function classifySignature(filePath) {
  if (process.platform !== 'darwin' || !filePath || !fs.existsSync(filePath)) return 'unknown';
  let out = '';
  try {
    out = cp.execSync(`codesign -dv "${filePath}" 2>&1`, { encoding: 'utf8', timeout: 8000, windowsHide: true });
  } catch (e) {
    out = `${e.stdout || ''}${e.stderr || ''}`;
    if (/not signed at all/i.test(out)) return 'unsigned';
    return 'unknown';
  }
  if (/Signature=adhoc/i.test(out) || /TeamIdentifier=not set/i.test(out)) return 'adhoc';
  if (/TeamIdentifier=\S+/.test(out)) return 'official';
  return 'unknown';
}

/**
 * Computes SHA-256 hex digest of a file using chunked reads (low memory footprint for 200MB+ binaries).
 * @param {string} filePath
 * @returns {string|null}
 */
export function computeFileSha256(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  let fd = null;
  try {
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024); // 4MB chunks
    fd = fs.openSync(filePath, 'r');
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } catch (e) {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

/**
 * Detects the installed Antigravity desktop or CLI version across macOS, Windows, and Linux.
 * @param {string} binaryPath
 * @param {boolean} isDesktop
 * @returns {string|null}
 */
export function detectAppVersion(binaryPath, isDesktop) {
  if (!binaryPath || !fs.existsSync(binaryPath)) return null;

  const statSig = getBinaryStatSig(binaryPath);
  const slotKey = `${isDesktop ? 'desktop' : 'cli'}|${binaryPath}`;
  const cached = appVersionCache.get(slotKey);
  if (statSig && cached && cached.sig === statSig) {
    return cached.value;
  }

  let detected = null;
  try {
    if (isDesktop) {
      if (process.platform === 'darwin') {
        const plistPath = path.resolve(path.dirname(binaryPath), '..', '..', 'Info.plist');
        if (fs.existsSync(plistPath)) {
          const content = fs.readFileSync(plistPath, 'utf8');
          const m = content.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
          if (m && m[1]) detected = m[1].trim();
        }
      } else if (process.platform === 'win32') {
        const exePath = path.resolve(path.dirname(binaryPath), '..', '..', 'Antigravity.exe');
        if (fs.existsSync(exePath)) {
          const escaped = exePath.replace(/'/g, "''");
          const ver = cp.execFileSync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item -LiteralPath '${escaped}').VersionInfo.ProductVersion`],
            { timeout: 3000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }
          ).trim();
          if (ver) detected = ver.replace(/\.0$/, '');
        }
      } else {
        const pkgCandidates = [
          path.resolve(path.dirname(binaryPath), '..', 'app', 'package.json'),
          path.resolve(path.dirname(binaryPath), '..', '..', 'package.json')
        ];
        for (const p of pkgCandidates) {
          if (fs.existsSync(p)) {
            const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
            if (pkg.version) {
              detected = String(pkg.version).trim();
              break;
            }
          }
        }
      }
    } else {
      const out = cp.execFileSync(binaryPath, ['--version'], {
        timeout: 2500,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true
      }).trim();
      const m = out.match(/(\d+\.\d+\.\d+[^\s]*)/);
      if (m) detected = m[1];
      else if (out) detected = out.split(/\r?\n/)[0].trim();
    }
  } catch (e) {}

  if (statSig) {
    appVersionCache.set(slotKey, { sig: statSig, value: detected });
  }
  return detected;
}

export async function detectAppVersionAsync(binaryPath, isDesktop) {
  if (!binaryPath || !fs.existsSync(binaryPath)) return null;

  const statSig = getBinaryStatSig(binaryPath);
  const slotKey = `${isDesktop ? 'desktop' : 'cli'}|${binaryPath}`;
  const cached = appVersionCache.get(slotKey);
  if (statSig && cached && cached.sig === statSig) {
    return cached.value;
  }

  let detected = null;
  try {
    if (isDesktop) {
      if (process.platform === 'darwin') {
        const plistPath = path.resolve(path.dirname(binaryPath), '..', '..', 'Info.plist');
        if (fs.existsSync(plistPath)) {
          const content = fs.readFileSync(plistPath, 'utf8');
          const m = content.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
          if (m && m[1]) detected = m[1].trim();
        }
      } else if (process.platform === 'win32') {
        const exePath = path.resolve(path.dirname(binaryPath), '..', '..', 'Antigravity.exe');
        if (fs.existsSync(exePath)) {
          const escaped = exePath.replace(/'/g, "''");
          const ver = await execFileTextAsync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item -LiteralPath '${escaped}').VersionInfo.ProductVersion`],
            3000
          );
          if (ver) detected = ver.split(/\r?\n/)[0].trim().replace(/\.0$/, '');
        }
      } else {
        const pkgCandidates = [
          path.resolve(path.dirname(binaryPath), '..', 'app', 'package.json'),
          path.resolve(path.dirname(binaryPath), '..', '..', 'package.json')
        ];
        for (const p of pkgCandidates) {
          if (fs.existsSync(p)) {
            const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
            if (pkg.version) {
              detected = String(pkg.version).trim();
              break;
            }
          }
        }
      }
    } else {
      const out = await execFileTextAsync(binaryPath, ['--version'], 2500);
      const m = out.match(/(\d+\.\d+\.\d+[^\s]*)/);
      if (m) detected = m[1];
      else if (out) detected = out.split(/\r?\n/)[0].trim();
    }
  } catch (e) {}

  if (statSig) {
    appVersionCache.set(slotKey, { sig: statSig, value: detected });
  }
  return detected;
}

/**
 * Reads version-bound backup metadata manifest.
 * @returns {Record<string, any>}
 */
function readBackupMeta() {
  try {
    if (fs.existsSync(BACKUP_META_FILE)) {
      return JSON.parse(fs.readFileSync(BACKUP_META_FILE, 'utf8')) || {};
    }
  } catch (e) {}
  return {};
}

/**
 * Persists version-bound backup metadata manifest atomically.
 * @param {Record<string, any>} meta
 */
function writeBackupMeta(meta) {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) {
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    }
    const tmp = `${BACKUP_META_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf8');
    fs.renameSync(tmp, BACKUP_META_FILE);
  } catch (e) {}
}

/**
 * Sweeps stale .old.<pid>, .restore.tmp.<pid>, .tmp.<pid>, and .stale.* files next to target binary.
 * Locked files (still held by running processes on Windows) are skipped silently.
 * @param {string} binaryPath
 */
function cleanupStaleTempFiles(binaryPath) {
  if (!binaryPath) return;
  try {
    const dir = path.dirname(binaryPath);
    const base = path.basename(binaryPath);
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir);
    for (const name of entries) {
      if (
        name.startsWith(`${base}.old.`) ||
        name.startsWith(`${base}.restore.tmp.`) ||
        name.startsWith(`${base}.tmp.`) ||
        name.startsWith(`${base}.stale.`)
      ) {
        try {
          fs.unlinkSync(path.join(dir, name));
        } catch (e) {
          // Still locked by a running process on Windows; will be cleaned on a future run
        }
      }
    }
  } catch (e) {}
}

/**
 * Resolves candidate binary paths across macOS, Linux, and Windows.
 * @returns {{ desktop: string|null, cli: string|null }}
 */
export function resolveTargetBinaries(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && targetBinariesCache && (now - targetBinariesCache.ts < 600000)) {
    return targetBinariesCache.value;
  }

  const result = { desktop: null, cli: null };
  const isWin = process.platform === 'win32';

  // 1. Desktop Language Server Candidates
  const desktopCandidates = [
    // Windows
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'resources', 'bin', 'language_server.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Antigravity', 'resources', 'bin', 'language_server.exe'),
    // macOS
    '/Applications/Antigravity.app/Contents/Resources/bin/language_server',
    path.join(os.homedir(), 'Applications/Antigravity.app/Contents/Resources/bin/language_server'),
    // Linux
    '/usr/lib/antigravity/resources/bin/language_server',
    '/opt/antigravity/resources/bin/language_server',
    path.join(os.homedir(), '.local', 'share', 'antigravity', 'resources', 'bin', 'language_server')
  ];

  // Fast static path scan first, avoiding slow PowerShell process inspection when binary exists at standard path
  for (let p of desktopCandidates) {
    if (fs.existsSync(p)) {
      p = preferRealBinaryOverWrapper(p);
      result.desktop = p;
      break;
    }
  }

  if (!result.desktop) {
    try {
      if (isWin) {
        const psCmd = 'Get-Process -Name language_server -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path | Select-Object -First 1';
        const psOut = cp.execSync(`powershell -NoProfile -Command "${psCmd}"`, {
          timeout: 3000,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true
        }).trim();
        if (psOut && fs.existsSync(psOut)) {
          result.desktop = psOut;
        }
      } else {
        const ps = cp.execSync('ps aux | grep -E "language_server --standalone" | grep -v grep', {
          encoding: 'utf8',
          timeout: 3000,
          stdio: ['pipe', 'pipe', 'ignore']
        });
        const match = ps.match(/(\/[^\s]+language_server)/);
        if (match && fs.existsSync(match[1])) {
          result.desktop = match[1];
        }
      }
    } catch (e) {}
  }

  // 2. agy CLI Candidates
  const cliCandidates = [
    // Windows
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe'),
    path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agy.exe'),
    path.join(os.homedir(), '.local', 'bin', 'agy.exe'),
    // macOS / Linux
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agy'),
    '/usr/local/bin/agy'
  ];

  for (const p of cliCandidates) {
    if (fs.existsSync(p)) {
      result.cli = p;
      break;
    }
  }

  if (!result.cli) {
    try {
      const whichCmd = isWin ? 'where.exe agy' : 'which agy';
      const whichAgy = cp.execSync(whichCmd, {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true
      }).trim();
      const firstLine = whichAgy.split(/\r?\n/)[0].trim();
      if (firstLine && fs.existsSync(firstLine)) {
        result.cli = firstLine;
      }
    } catch (e) {}
  }

  targetBinariesCache = { ts: now, value: result };
  return result;
}

/**
 * Some users replace bin/language_server with a tiny shell wrapper (e.g. to append hidden
 * flags) and keep the real binary next to it as language_server.real. Patching the wrapper
 * is meaningless, so follow it to the real file when that layout is detected.
 * @param {string} p
 * @returns {string}
 */
function preferRealBinaryOverWrapper(p) {
  try {
    if (path.extname(p) === '.real') return p;
    const fd = fs.openSync(p, 'r');
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
    const isMachO = head.readUInt32BE(0) === 0xfeedfacf || head.readUInt32LE(0) === 0xfeedfacf;
    if (isMachO || p.endsWith('.exe')) return p;
    const real = `${p}.real`;
    if (fs.existsSync(real)) return real;
  } catch (e) {}
  return p;
}

/**
 * Runs agy-patch.py --dry-run and classifies whether the binary is clean official unpatched,
 * patched at the target preset, or patched at a different preset.
 * @param {string} binaryPath
 * @param {number|null} targetLimit
 * @returns {Promise<{output: string, isUnlockedAtPreset: boolean, isOfficialUnpatched: boolean, isPatchedAny: boolean, assessorState: string}>}
 */
async function runPatchDryRun(binaryPath, targetLimit) {
  const py = await resolvePythonAsync();
  const args = [AGY_PATCH_PY, '--binary', binaryPath, '--dry-run'];
  if (targetLimit && targetLimit > 0) {
    args.push('--limit', String(targetLimit));
  } else {
    args.push('--limit', '0');
  }

  return new Promise((resolve) => {
    cp.execFile(py, args, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout || ''}\n${stderr || ''}`.trim();
      // "[i] assessor: disabled|enabled|missing|unknown" is printed by every agy-patch.py run
      const assessorMatch = output.match(/\[i\] assessor: (\w+)/);
      const assessorState = assessorMatch ? assessorMatch[1] : 'unknown';
      const gate3bPatched = /\[=\] \[Gate 3B\][^\n]*already patched/.test(output);
      const gate3bUnpatched = output.includes('[*] [Gate 3B]');
      const gate2Patched = /\[=\] \[Gate 2\][^\n]*already patched/.test(output);
      const gate2Unpatched = output.includes('[*] [Gate 2]');

      // Clean official unpatched: Gate 3B has not been bypassed (and Gate 2, if present, has not been bypassed),
      // and the command assessor gate is untouched
      const isOfficialUnpatched = gate3bUnpatched && !gate3bPatched && !gate2Patched && assessorState !== 'disabled';
      const isPatchedAny = gate3bPatched || gate2Patched;
      const isUnlockedAtPreset = output.includes('all gates already unlocked; nothing to write') ||
        (output.includes('[=]') && !output.includes('[*]') && isPatchedAny);

      resolve({
        output,
        isUnlockedAtPreset,
        isOfficialUnpatched,
        isPatchedAny,
        assessorState
      });
    });
  });
}

/**
 * Runs agy-patch.py --probe and returns the per-gate patch-site report.
 * UI options are driven by which sites actually exist / are applied, never by the app version.
 * @param {string} binaryPath
 * @returns {Promise<{ok: boolean, arch: string|null, layout: string|null, gates: Record<string, any>, error?: string}>}
 */
async function probeBinaryGates(binaryPath) {
  try {
    const py = await resolvePythonAsync();
    const out = await new Promise((resolve, reject) => {
      cp.execFile(
        py,
        [AGY_PATCH_PY, '--binary', binaryPath, '--probe'],
        { timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) return reject(new Error(`${err.message}${stderr ? `: ${String(stderr).trim()}` : ''}`));
          resolve(String(stdout || '').trim());
        }
      );
    });
    const line = out.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
    const report = JSON.parse(line || '{}');
    return { ok: true, arch: report.arch || null, layout: report.layout || null, gates: report.gates || {} };
  } catch (err) {
    return { ok: false, arch: null, layout: null, gates: {}, error: err.message };
  }
}

/**
 * Turns the patch-site report into per-option availability for the UI.
 * @param {{ok?: boolean, layout?: string|null, gates?: Record<string, any>, error?: string}} probe
 * @param {{ hasBackup?: boolean }} [ctx]
 */
export function buildGateCapabilities(probe, { hasBackup = false } = {}) {
  const gates = (probe && probe.gates) || {};
  const statusOf = (id) => (gates[id] && gates[id].status) || 'missing';
  const usable = (s) => s === 'available' || s === 'patched';
  const mk = (available, reason) => ({ available: Boolean(available), reason: available ? '' : (reason || '') });

  const gate1 = statusOf('gate1');
  const gate2 = statusOf('gate2');
  const gate3a = statusOf('gate3a');
  const gate3b = statusOf('gate3b');
  const gateS = statusOf('gateS');
  const envfix = statusOf('envfix');

  const probeFailed = Boolean(probe && probe.ok === false);
  const probeErr = probeFailed ? (probe.error || '点位探测失败') : '';
  const contextUnlockUsable = usable(gate3a) || usable(gate3b);
  const presetUsable = usable(gate3a);
  const assessorUsable = usable(gateS);

  const options = {
    preset256k: mk(true, ''),
    preset512k: mk(presetUsable, probeErr || '点位报告：没有可写入上下文上限的点位（Gate 3A 缺失）'),
    preset900k: mk(presetUsable, probeErr || '点位报告：没有可写入上下文上限的点位（Gate 3A 缺失）'),
    unlock: mk(contextUnlockUsable, probeErr || '点位报告：没有可用的上下文门点位（Gate 3A / 3B 都不存在或不受支持）'),
    assessor: mk(assessorUsable, probeErr || '点位报告：没有可用的审查链点位（Gate S 缺失）'),
    restore: mk(Boolean(hasBackup), '没有与当前版本绑定的官方原版备份')
  };

  const notes = [];
  if (gate1 === 'not_present' || gate2 === 'not_present') {
    const gone = [gate1 === 'not_present' ? 'Gate 1 (offersContextWindow)' : null,
      gate2 === 'not_present' ? 'Gate 2 (ContextWindowChoice)' : null].filter(Boolean);
    notes.push(`当前二进制没有 ${gone.join('、')} 点位（窗口档位选择机制已移除）`);
  }
  if (gate2 === 'not_present') {
    notes.push('自动压缩上限改用原生环境变量 AGY_CLI_AUTO_COMPACT_OVERRIDE（如 900000 / 900K / 90%）覆盖');
  }
  if (envfix === 'native') {
    notes.push('AGY_CLI_AUTO_COMPACT_OVERRIDE 由二进制原生读取，不需要补丁');
  }

  return {
    ok: !probeFailed,
    layout: (probe && probe.layout) || null,
    gates,
    options,
    notes
  };
}

/**
 * Derives "is a patch applied / is the binary pristine" purely from the gate-site probe report.
 * @param {{ok?: boolean, gates?: Record<string, any>}} probe
 * @param {number|null} [presetLimit]
 */
export function classifyGates(probe, presetLimit = null) {
  const gates = (probe && probe.gates) || {};
  const st = (id) => (gates[id] && gates[id].status) || 'missing';
  const isPatched = (id) => st(id) === 'patched';
  const probeOk = !(probe && probe.ok === false);

  const contextIds = ['gate1', 'gate2', 'gate3a', 'gate3b'];
  const applicable = contextIds.filter((id) => ['available', 'patched'].includes(st(id)));
  const contextPatchedAny = contextIds.some(isPatched);
  const allContextPatched = applicable.length > 0 && applicable.every(isPatched);

  const gate3aLimit = gates.gate3a && typeof gates.gate3a.limit === 'number' ? gates.gate3a.limit : null;
  const limitMatches = gate3aLimit === null || gate3aLimit === 0 || !presetLimit || gate3aLimit === presetLimit;

  const anyPatched = ['gate1', 'gate2', 'gate3a', 'gate3b', 'gateS', 'envfix'].some(isPatched);
  const isOfficialUnpatched = probeOk && !anyPatched
    && st('gate3a') === 'available' && st('gate3b') === 'available';

  return {
    probeOk,
    gate3aLimit,
    contextPatchedAny,
    allContextPatched,
    isPatchedAny: anyPatched,
    isOfficialUnpatched,
    isUnlockedAtPreset: allContextPatched && limitMatches,
    assessorDisabled: isPatched('gateS')
  };
}

/**
 * Executes agy-patch.py dry-run to determine whether a binary is unlocked and whether a valid version-matched backup exists.
 * @param {string} binaryPath
 * @param {'desktop'|'cli'} [key='desktop']
 */
export async function inspectBinaryUnlock(binaryPath, key = 'desktop') {
  if (!binaryPath || !fs.existsSync(binaryPath)) {
    return {
      path: binaryPath,
      exists: false,
      isUnlocked: false,
      isOfficialUnpatched: false,
      details: 'Binary not found',
      hasBackup: false,
      appVersion: null,
      assessorDisabled: false,
      layout: null,
      gates: {},
      capabilities: buildGateCapabilities({ ok: false, gates: {}, error: 'Binary not found' }, { hasBackup: false })
    };
  }

  const preset = getSavedPreset();
  const limitArg = preset.targetLimit ?? 512000;
  const statSig = getBinaryStatSig(binaryPath);
  const meta = readBackupMeta()[key];
  const bakSig = meta?.backupPath ? (getBinaryStatSig(meta.backupPath) || 'missing') : 'none';
  const cacheSig = statSig ? `${binaryPath}|${statSig}|${preset.preset}|${limitArg}|${bakSig}` : null;
  const cached = unlockInspectCache.get(key);
  if (cacheSig && cached && cached.sig === cacheSig) {
    return cached.result;
  }

  const [dry, appVersion, probe] = await Promise.all([
    runPatchDryRun(binaryPath, limitArg),
    detectAppVersionAsync(binaryPath, key === 'desktop'),
    probeBinaryGates(binaryPath)
  ]);

  // Check if a valid version-bound backup exists for this binary
  let hasValidBackup = false;
  if (meta && meta.backupPath && fs.existsSync(meta.backupPath)) {
    if (!meta.appVersion || !appVersion || meta.appVersion === appVersion) {
      hasValidBackup = true;
    }
  }

  const gateVerdict = classifyGates(probe, limitArg);

  const result = {
    path: binaryPath,
    exists: true,
    isUnlocked: gateVerdict.isUnlockedAtPreset,
    isOfficialUnpatched: gateVerdict.isOfficialUnpatched,
    details: dry.output,
    hasBackup: hasValidBackup,
    appVersion,
    assessorDisabled: gateVerdict.assessorDisabled,
    layout: probe.layout || null,
    gates: probe.gates || {},
    verdict: gateVerdict,
    capabilities: buildGateCapabilities(probe, { hasBackup: hasValidBackup })
  };
  if (cacheSig) {
    unlockInspectCache.set(key, { sig: cacheSig, result });
  }
  return result;
}

/**
 * Gets overall unlock status for both Desktop and CLI
 * @param {{ forceRefresh?: boolean }} [options]
 * @returns {Promise<{desktop: any, cli: any, activePreset: string, targetLimit: number|null}>}
 */
export async function getOverallUnlockStatus({ forceRefresh = false } = {}) {
  if (forceRefresh) {
    clearUnlockCaches();
  }
  const binaries = resolveTargetBinaries(forceRefresh);
  const [desktopStatus, cliStatus] = await Promise.all([
    binaries.desktop ? inspectBinaryUnlock(binaries.desktop, 'desktop') : Promise.resolve(null),
    binaries.cli ? inspectBinaryUnlock(binaries.cli, 'cli') : Promise.resolve(null)
  ]);

  const preset = getSavedPreset();
  return {
    desktop: desktopStatus,
    cli: cliStatus,
    activePreset: preset.preset,
    targetLimit: preset.targetLimit,
    config: getConfigReport()
  };
}

/**
 * Safely replaces a destination binary file atomically, handling Windows process locking cleanly
 * without leaving orphaned temp files behind.
 * @param {string} srcFile Temporary prepared file path (will be moved to dstFile)
 * @param {string} dstFile Destination file path
 */
function safeReplaceBinary(srcFile, dstFile) {
  if (process.platform === 'win32') {
    try {
      // Try direct rename/replace first (works when binary is not running)
      fs.renameSync(srcFile, dstFile);
    } catch (err) {
      // Binary is locked by a running process on Windows: rename running binary away first, then move srcFile into place
      const oldFile = `${dstFile}.old.${process.pid}`;
      try {
        if (fs.existsSync(oldFile)) {
          try { fs.unlinkSync(oldFile); } catch {}
        }
        fs.renameSync(dstFile, oldFile);
        fs.renameSync(srcFile, dstFile);
      } catch (e2) {
        throw err;
      }
    }
  } else {
    // POSIX atomic replace (refreshes inode & macOS cs_blob cache)
    fs.renameSync(srcFile, dstFile);
  }
}

/**
 * Ensures a clean, version-matched official backup exists before patching.
 * If Antigravity updated to a new official version, automatically refreshes the backup so stale versions never persist.
 * @param {{ key: 'desktop'|'cli', name: string, path: string, isDesktop: boolean }} item
 * @param {boolean} isOfficialUnpatched
 * @returns {{ refreshed: boolean, appVersion: string|null, origSha256: string|null }}
 */
async function ensureVersionSafeBackup(item, isOfficialUnpatched) {
  const metaAll = readBackupMeta();
  const existing = metaAll[item.key];
  const currentSha = computeFileSha256(item.path);
  const appVersion = await detectAppVersionAsync(item.path, item.isDesktop);

  if (!isOfficialUnpatched) {
    // Binary is already patched (e.g. changing 512K -> 900K). Keep the clean original backup untouched.
    return {
      refreshed: false,
      appVersion: existing?.appVersion || appVersion,
      origSha256: existing?.origSha256 || null
    };
  }

  const backupFileName = `${item.key}_${path.basename(item.path)}.orig`;
  const backupPath = path.join(BACKUPS_DIR, backupFileName);
  const needsRefresh =
    !existing ||
    !existing.backupPath ||
    !fs.existsSync(existing.backupPath) ||
    existing.origSha256 !== currentSha ||
    (appVersion && existing.appVersion && existing.appVersion !== appVersion);

  if (needsRefresh && currentSha) {
    const backupExists = existing?.backupPath && fs.existsSync(existing.backupPath);
    const currentSig = classifySignature(item.path);
    const backupSig = backupExists ? classifySignature(existing.backupPath) : 'unknown';
    // Never clobber a clean vendor-signed backup with an ad-hoc re-signed binary.
    // Closing Gate S puts the original bytes back but leaves the file ad-hoc signed, so
    // `origSha256 !== currentSha` alone used to overwrite the official backup for good.
    if (backupExists && backupSig === 'official' && currentSig !== 'official') {
      return {
        refreshed: false,
        appVersion: existing?.appVersion || appVersion,
        origSha256: existing?.origSha256 || null,
        keptOfficialBackup: true
      };
    }
    if (!fs.existsSync(BACKUPS_DIR)) {
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    }
    const tmpBak = `${backupPath}.tmp.${process.pid}`;
    try {
      fs.copyFileSync(item.path, tmpBak);
      fs.renameSync(tmpBak, backupPath);
      metaAll[item.key] = {
        binaryPath: item.path,
        appVersion,
        origSha256: currentSha,
        patchedSha256: null,
        origSize: fs.statSync(item.path).size,
        backupPath,
        backedUpAt: new Date().toISOString()
      };
      writeBackupMeta(metaAll);
      return { refreshed: true, appVersion, origSha256: currentSha };
    } catch (e) {
      if (fs.existsSync(tmpBak)) {
        try { fs.unlinkSync(tmpBak); } catch {}
      }
    }
  }

  return { refreshed: false, appVersion, origSha256: currentSha };
}

/**
 * Unlocks the specified binary or all detected binaries with version-bound backup management.
 * @param {'desktop'|'cli'|'all'} [target='all']
 * @returns {Promise<{success: boolean, message: string, output: string}>}
 */
export async function applyUnlock(target = 'all', options = {}) {
  const opts = options || {};
  const contextUnlock = opts.contextUnlock !== false;
  const wantAssessor = Boolean(opts.assessor);
  const preset = (opts.preset && Object.prototype.hasOwnProperty.call(PRESET_LIMITS, opts.preset))
    ? { preset: opts.preset, targetLimit: PRESET_LIMITS[opts.preset] }
    : getSavedPreset();

  if (!contextUnlock && !wantAssessor) {
    return { success: false, message: '没有选中任何选项（上下文解锁 / 绕过工具验证）', output: '' };
  }
  // 256K is the official default: there is no context-window site to patch, so restore instead
  if (contextUnlock && preset.preset === '256k') {
    return restoreOriginal(target);
  }

  const binaries = resolveTargetBinaries(true);
  const targets = [];
  if ((target === 'desktop' || target === 'all') && binaries.desktop) {
    targets.push({ key: 'desktop', name: '桌面端 Language Server', path: binaries.desktop, isDesktop: true });
  }
  if ((target === 'cli' || target === 'all') && binaries.cli) {
    targets.push({ key: 'cli', name: 'agy CLI 终端', path: binaries.cli, isDesktop: false });
  }

  if (targets.length === 0) {
    return { success: false, message: '未找到可解锁的目标二进制文件', output: '' };
  }

  const results = [];
  let allSuccess = true;
  const py = await resolvePythonAsync();

  for (const item of targets) {
    cleanupStaleTempFiles(item.path);

    // 1. Check whether target is clean official unpatched; if so, create/refresh version-bound backup
    const preVerdict = classifyGates(await probeBinaryGates(item.path), preset.targetLimit ?? null);
    const bakInfo = await ensureVersionSafeBackup(item, preVerdict.isOfficialUnpatched);

    // 2. Patch binary in-place (skip legacy .bak next to binary; backups live cleanly in BACKUPS_DIR)
    const res = await new Promise((resolve) => {
      const args = [AGY_PATCH_PY, '--binary', item.path, '--in-place', '--no-backup'];
      if (contextUnlock) args.push('--limit', String(preset.targetLimit || 512000));
      if (wantAssessor) {
        args.push('--disable-assessor');
        if (!contextUnlock) args.push('--assessor-only');
      }

      cp.execFile(py, args, { timeout: 30000, windowsHide: true }, (err, stdout, stderr) => {
        const out = `${stdout || ''}\n${stderr || ''}`.trim();
        if (err && !out.includes('all gates already unlocked')) {
          resolve({ success: false, name: item.name, output: out, error: err.message });
        } else {
          const bakNote = bakInfo.refreshed
            ? `[i] 已更新官方原版安全备份 (${bakInfo.appVersion ? `v${bakInfo.appVersion}, ` : ''}sha256:${(bakInfo.origSha256 || '').slice(0, 12)})\n`
            : '';
          resolve({ success: true, name: item.name, output: `${bakNote}${out}` });
        }
      });
    });

    // 3. Record patched SHA-256 into backup-meta.json to prevent cross-version downgrade on future restore
    if (res.success) {
      const newSha = computeFileSha256(item.path);
      if (newSha) {
        const metaAll = readBackupMeta();
        if (metaAll[item.key]) {
          metaAll[item.key].patchedSha256 = newSha;
          metaAll[item.key].patchedAt = new Date().toISOString();
          writeBackupMeta(metaAll);
        }
      }
    }

    cleanupStaleTempFiles(item.path);
    results.push(res);
    if (!res.success) allSuccess = false;
  }

  const outputSummary = results.map(r => `[${r.name}] ${r.success ? '解锁成功' : '失败'}\n${r.output}`).join('\n\n');
  clearUnlockCaches();
  const restartHint = process.platform === 'darwin'
    ? '请完全退出并重启 Antigravity 应用（Cmd+Q）以加载新进程。'
    : '请完全退出并重启 Antigravity 应用（在任务栏/托盘退出后重新打开）以加载新进程。';

  return {
    success: allSuccess,
    message: allSuccess ? `目标上下文已成功解锁！${restartHint}` : '解锁过程中遇到部分异常，请查看详情。',
    output: outputSummary
  };
}

/**
 * Restores original backup for the specified target with strict version & SHA-256 anti-downgrade guards.
 * Works safely across macOS (preserving authentic Apple/Google codesign), Linux, and Windows.
 * @param {'desktop'|'cli'|'all'} [target='all']
 * @returns {Promise<{success: boolean, message: string}>}
 */
export async function restoreOriginal(target = 'all') {
  const binaries = resolveTargetBinaries(true);
  const targets = [];
  if ((target === 'desktop' || target === 'all') && binaries.desktop) {
    targets.push({ key: 'desktop', name: '桌面端 language_server', path: binaries.desktop, isDesktop: true, codesignId: 'language_server' });
  }
  if ((target === 'cli' || target === 'all') && binaries.cli) {
    targets.push({ key: 'cli', name: 'agy CLI', path: binaries.cli, isDesktop: false, codesignId: 'cli' });
  }

  if (targets.length === 0) {
    return { success: false, message: '未检测到目标二进制文件' };
  }

  const messages = [];
  let anyRestored = false;
  let anyAlreadyOfficial = false;
  let anyBlocked = false;
  const metaAll = readBackupMeta();

  try {
    for (const item of targets) {
      cleanupStaleTempFiles(item.path);

      const currentVersion = await detectAppVersionAsync(item.path, item.isDesktop);
      const currentSha = computeFileSha256(item.path);
      const verdict = classifyGates(await probeBinaryGates(item.path), null);

      // Guard 1: Already official unpatched binary -> NEVER overwrite with any backup!
      // Exception: if the bytes are back to the original prologue but the file is ad-hoc
      // re-signed (Gate S toggled off), the vendor signature is gone: fall through so the
      // official-signed backup can be put back.
      if (verdict.isOfficialUnpatched) {
        const sig = classifySignature(item.path);
        const metaForGuard = metaAll[item.key];
        const hasBackup = !!(metaForGuard && metaForGuard.backupPath && fs.existsSync(metaForGuard.backupPath));
        if (sig !== 'adhoc' || !hasBackup) {
          messages.push(`${item.name} 当前已是官方原版${currentVersion ? ` (v${currentVersion})` : ''}，无需还原`);
          anyAlreadyOfficial = true;
          continue;
        }
      }

      const meta = metaAll[item.key];
      // Guard 2: Require version-bound backup metadata (do NOT blindly trust legacy Desktop backups)
      if (!meta || !meta.backupPath || !fs.existsSync(meta.backupPath)) {
        messages.push(`${item.name} 未找到与当前版本绑定的安全备份（已拒绝使用无版本校验的旧备份以防降级）`);
        anyBlocked = true;
        continue;
      }

      // Guard 3: Strict version & patched SHA-256 binding
      if (meta.appVersion && currentVersion && meta.appVersion !== currentVersion) {
        messages.push(`${item.name} 备份属于旧版本 (v${meta.appVersion})，当前版本为 v${currentVersion}，已阻止还原以防止降级`);
        anyBlocked = true;
        continue;
      }
      if (meta.patchedSha256 && currentSha && meta.patchedSha256 !== currentSha) {
        messages.push(`${item.name} 当前文件与上次补丁记录的哈希不匹配（可能已被官方更新覆盖），已阻止还原以防止降级`);
        anyBlocked = true;
        continue;
      }

      // Guard 4: Verify backup file integrity before replacing
      const backupSha = computeFileSha256(meta.backupPath);
      if (meta.origSha256 && backupSha !== meta.origSha256) {
        messages.push(`${item.name} 备份文件完整性校验失败，已中止还原`);
        anyBlocked = true;
        continue;
      }

      // Perform clean atomic restore with guaranteed temp-file cleanup
      const tmpFile = `${item.path}.restore.tmp.${process.pid}`;
      try {
        fs.copyFileSync(meta.backupPath, tmpFile);
        if (process.platform !== 'win32') {
          fs.chmodSync(tmpFile, 0o755);
        }

        if (process.platform === 'darwin') {
          // Preserve genuine official Apple/Google signature if valid; only ad-hoc resign if verification fails
          let sigValid = false;
          try {
            cp.execSync(`codesign --verify --strict "${tmpFile}"`, { stdio: 'ignore' });
            sigValid = true;
          } catch (e) {}

          if (!sigValid) {
            try {
              cp.execSync(`codesign --force --sign - --options runtime --identifier ${item.codesignId} "${tmpFile}"`, { stdio: 'ignore' });
            } catch (e) {
              try {
                cp.execSync(`codesign --force --sign - "${tmpFile}"`, { stdio: 'ignore' });
              } catch (e2) {}
            }
          }
        }

        safeReplaceBinary(tmpFile, item.path);

        // Update metadata to reflect restored state
        meta.patchedSha256 = null;
        meta.restoredAt = new Date().toISOString();
        writeBackupMeta(metaAll);

        messages.push(`已安全恢复官方原版 ${item.name}${currentVersion ? ` (v${currentVersion})` : ''} (需重启应用生效)`);
        anyRestored = true;
      } finally {
        if (fs.existsSync(tmpFile)) {
          try { fs.unlinkSync(tmpFile); } catch {}
        }
        cleanupStaleTempFiles(item.path);
      }
    }

    if (anyRestored) {
      clearUnlockCaches();
      return { success: true, message: messages.join('；') + '。' };
    }
    if (anyAlreadyOfficial && !anyBlocked) {
      clearUnlockCaches();
      return { success: true, message: messages.join('；') + '。' };
    }
    return {
      success: false,
      message: messages.length > 0 ? messages.join('；') + '。' : '未找到可供安全还原的备份文件'
    };
  } catch (err) {
    return { success: false, message: `恢复失败: ${err.message}` };
  }
}

/**
 * Toggles Gate S (config.CommandAssessorEnabled -> return false) on the detected binaries.
 * Disabling keeps the Jetski command assessor from registering, so the background safety
 * monitors (agy_tool_safety / sir_flash_lite / severe_internal_risks_agy) stop running.
 * Independent of the context-window gates: toggling it does not touch them, and the
 * version-bound backup taken by the context unlock also covers "还原备份" for this gate.
 * @param {boolean} disabled
 * @param {'desktop'|'cli'|'all'} [target='all']
 * @returns {Promise<{success: boolean, message: string, output: string}>}
 */
export async function setAssessorDisabled(disabled, target = 'all') {
  const binaries = resolveTargetBinaries(true);
  const targets = [];
  if ((target === 'desktop' || target === 'all') && binaries.desktop) {
    targets.push({ key: 'desktop', name: '桌面端 Language Server', path: binaries.desktop, isDesktop: true });
  }
  if ((target === 'cli' || target === 'all') && binaries.cli) {
    targets.push({ key: 'cli', name: 'agy CLI 终端', path: binaries.cli, isDesktop: false });
  }
  if (targets.length === 0) {
    return { success: false, message: '未找到可操作的目标二进制文件', output: '' };
  }

  const py = await resolvePythonAsync();
  const preset = getSavedPreset();
  const results = [];
  let allSuccess = true;

  for (const item of targets) {
    cleanupStaleTempFiles(item.path);

    // Same version-bound backup as the context unlock, so "还原备份" also reverts this gate.
    const preVerdict = classifyGates(await probeBinaryGates(item.path), preset.targetLimit ?? null);
    const bakInfo = await ensureVersionSafeBackup(item, preVerdict.isOfficialUnpatched);

    const args = disabled
      ? [AGY_PATCH_PY, '--binary', item.path, '--in-place', '--no-backup', '--disable-assessor', '--assessor-only']
      : [AGY_PATCH_PY, '--binary', item.path, '--in-place', '--no-backup', '--enable-assessor'];
    const res = await new Promise((resolve) => {
      cp.execFile(py, args, { timeout: 30000, windowsHide: true }, (err, stdout, stderr) => {
        const out = `${stdout || ''}\n${stderr || ''}`.trim();
        const gateLine = (out.match(/\[(?:\*|=|!)\] \[Gate S\].*/) || [''])[0];
        if (err && !out.includes('nothing to write')) {
          resolve({ success: false, name: item.name, output: out, error: err.message });
        } else {
          resolve({ success: true, name: item.name, output: gateLine || out });
        }
      });
    });

    // Keep backup-meta in step with the on-disk hash so restoreOriginal's anti-downgrade guard still passes.
    if (res.success) {
      const newSha = computeFileSha256(item.path);
      const metaAll = readBackupMeta();
      if (newSha && metaAll[item.key]) {
        metaAll[item.key].patchedSha256 = newSha;
        metaAll[item.key].patchedAt = new Date().toISOString();
        writeBackupMeta(metaAll);
      }

      // Turning Gate S back on restores the original prologue bytes, but our rewrite leaves
      // the binary ad-hoc re-signed. When nothing else is patched, put the vendor-signed
      // backup back so the file keeps its official signature (and a later unlock cannot
      // mistake the ad-hoc copy for a new official build).
      if (!disabled) {
        const afterVerdict = classifyGates(await probeBinaryGates(item.path), preset.targetLimit ?? null);
        if (afterVerdict.isOfficialUnpatched) {
          const meta = metaAll[item.key];
          if (meta && meta.backupPath && fs.existsSync(meta.backupPath)) {
            const backupSha = computeFileSha256(meta.backupPath);
            if (!meta.origSha256 || backupSha === meta.origSha256) {
              const tmpFile = `${item.path}.restore.tmp.${process.pid}`;
              try {
                fs.copyFileSync(meta.backupPath, tmpFile);
                if (process.platform !== 'win32') fs.chmodSync(tmpFile, 0o755);
                safeReplaceBinary(tmpFile, item.path);
                const metaNow = readBackupMeta();
                if (metaNow[item.key]) {
                  metaNow[item.key].patchedSha256 = null;
                  metaNow[item.key].restoredAt = new Date().toISOString();
                  writeBackupMeta(metaNow);
                }
              } finally {
                if (fs.existsSync(tmpFile)) {
                  try { fs.unlinkSync(tmpFile); } catch {}
                }
              }
            }
          }
        }
      }
    }

    cleanupStaleTempFiles(item.path);
    results.push(res);
    if (!res.success) allSuccess = false;
  }

  const outputSummary = results.map(r => `[${r.name}] ${r.success ? (disabled ? '已绕过工具验证' : '已恢复工具验证') : '失败'}\n${r.output}`).join('\n\n');
  clearUnlockCaches();
  const restartHint = process.platform === 'darwin'
    ? '请完全退出并重启 Antigravity 应用（Cmd+Q）以加载新进程。'
    : '请完全退出并重启 Antigravity 应用（在任务栏/托盘退出后重新打开）以加载新进程。';

  return {
    success: allSuccess,
    message: allSuccess
      ? `${disabled ? '已绕过工具验证' : '工具验证已恢复'}！${restartHint}`
      : '操作过程中遇到部分异常，请查看详情。',
    output: outputSummary
  };
}

const CLI_SETTINGS_FILE = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
const ENV_OVERRIDE_VAR = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';
const ENV_BLOCK_START = '# >>> agy-context: AGY_CLI_AUTO_COMPACT_OVERRIDE >>>';
const ENV_BLOCK_END = '# <<< agy-context: AGY_CLI_AUTO_COMPACT_OVERRIDE <<<';

function readJsonSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (e) {}
  return null;
}

/** Shell rc file that a new terminal sources, per platform. */
export function getShellRcPath() {
  if (process.platform === 'darwin') return path.join(os.homedir(), '.zshrc');
  if (process.platform === 'linux') return path.join(os.homedir(), '.bashrc');
  return null;
}

/** Reads the managed AGY_CLI_AUTO_COMPACT_OVERRIDE value written into the shell rc. */
export function readManagedOverride(rcPath = getShellRcPath()) {
  if (!rcPath || !fs.existsSync(rcPath)) return null;
  try {
    const text = fs.readFileSync(rcPath, 'utf8');
    const startIdx = text.indexOf(ENV_BLOCK_START);
    const endIdx = text.indexOf(ENV_BLOCK_END);
    if (startIdx < 0 || endIdx < startIdx) return null;
    const block = text.slice(startIdx, endIdx + ENV_BLOCK_END.length);
    const m = block.match(/export\s+AGY_CLI_AUTO_COMPACT_OVERRIDE=["']?([^"'\s]+)["']?/);
    return m ? m[1] : null;
  } catch (e) {
    return null;
  }
}

/** Validates an AGY_CLI_AUTO_COMPACT_OVERRIDE value (integer, 900K, 1M or 90%). */
export function isValidAutoCompactOverride(value) {
  return /^\d+$/.test(value) || /^\d+%$/.test(value) || /^\d+[KkMm]$/.test(value);
}

/** Snapshot of the current config files and env override (shown in the dashboard). */
export function getConfigReport() {
  const rcPath = getShellRcPath();
  const envValue = process.env[ENV_OVERRIDE_VAR] || null;
  const rcValue = readManagedOverride(rcPath);
  return {
    cliSettings: {
      path: CLI_SETTINGS_FILE,
      exists: fs.existsSync(CLI_SETTINGS_FILE),
      config: readJsonSafe(CLI_SETTINGS_FILE)
    },
    pluginSettings: {
      path: CONFIG_FILE,
      exists: fs.existsSync(CONFIG_FILE),
      config: readJsonSafe(CONFIG_FILE)
    },
    shellRc: rcPath
      ? { path: rcPath, exists: fs.existsSync(rcPath), override: rcValue }
      : null,
    env: {
      name: ENV_OVERRIDE_VAR,
      value: envValue,
      configured: rcValue || null,
      effective: envValue || rcValue || null
    }
  };
}

/**
 * Writes (or removes, when value is null/empty) the managed AGY_CLI_AUTO_COMPACT_OVERRIDE
 * export block in the user's shell rc. New terminals pick it up; the CLI reads it natively.
 */
export function setAutoCompactOverride(value) {
  const rcPath = getShellRcPath();
  if (!rcPath) {
    return { success: false, message: '当前平台不支持写入 shell 配置（仅 macOS ~/.zshrc / Linux ~/.bashrc）' };
  }
  const clean = value == null ? '' : String(value).trim();
  if (clean && !isValidAutoCompactOverride(clean)) {
    return { success: false, message: `不合法的覆盖值：${clean}（支持 900000、900K、1M、90%）` };
  }
  let text = '';
  try {
    if (fs.existsSync(rcPath)) text = fs.readFileSync(rcPath, 'utf8');
  } catch (e) {
    return { success: false, message: `读取 ${rcPath} 失败：${e.message}` };
  }

  // Drop any existing managed block (from ENV_BLOCK_START to ENV_BLOCK_END inclusive),
  // together with the blank separator line that precedes it.
  const startIdx = text.indexOf(ENV_BLOCK_START);
  const endIdx = text.indexOf(ENV_BLOCK_END);
  if (startIdx >= 0 && endIdx >= startIdx) {
    let from = startIdx;
    let to = endIdx + ENV_BLOCK_END.length;
    if (text[to] === '\n') to += 1;
    if (from >= 2 && text[from - 1] === '\n' && text[from - 2] === '\n') from -= 1;
    text = text.slice(0, from) + text.slice(to);
  }

  if (clean) {
    if (text.length > 0) {
      if (!text.endsWith('\n')) text += '\n';
      if (!text.endsWith('\n\n')) text += '\n';
    }
    text += `${ENV_BLOCK_START}\nexport ${ENV_OVERRIDE_VAR}=${clean}\n${ENV_BLOCK_END}\n`;
  }

  try {
    fs.writeFileSync(rcPath, text, 'utf8');
  } catch (e) {
    return { success: false, message: `写入 ${rcPath} 失败：${e.message}` };
  }

  return {
    success: true,
    path: rcPath,
    value: clean || null,
    message: clean
      ? `已写入 ${rcPath}：${ENV_OVERRIDE_VAR}=${clean}（新开终端后生效）`
      : `已从 ${rcPath} 移除 ${ENV_OVERRIDE_VAR}`
  };
}

/**
 * Reads user saved preset from local plugin data
 * @returns {{ preset: string, targetLimit: number|null }}
 */
export function getSavedPreset() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      const rawPreset = data.preset;
      const preset = Object.prototype.hasOwnProperty.call(PRESET_LIMITS, rawPreset) ? rawPreset : '512k';
      return {
        preset,
        targetLimit: PRESET_LIMITS[preset]
      };
    }
  } catch (e) {}

  return { preset: '512k', targetLimit: PRESET_LIMITS['512k'] };
}

/**
 * Saves chosen preset to plugin data and synchronizes to CLI settings.json if exists
 * @param {string} preset ('900k' | '512k' | '256k')
 * @returns {{ preset: string, targetLimit: number, syncedCli: boolean }}
 */
export function savePreset(preset) {
  const validKey = Object.prototype.hasOwnProperty.call(PRESET_LIMITS, preset) ? preset : '512k';
  try {
    if (!fs.existsSync(USER_CONFIG_DIR)) {
      fs.mkdirSync(USER_CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({
      preset: validKey,
      updatedAt: new Date().toISOString()
    }, null, 2), 'utf8');
  } catch (e) {}

  // Synchronize with ~/.gemini/antigravity-cli/settings.json if it exists
  let syncedCli = false;
  try {
    const cliSettingsPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
    if (fs.existsSync(cliSettingsPath)) {
      const settings = JSON.parse(fs.readFileSync(cliSettingsPath, 'utf8'));
      let cwVal = '512K';
      if (validKey === '900k') cwVal = '900K';
      else if (validKey === '256k') cwVal = '256K';

      settings.contextWindow = cwVal;
      fs.writeFileSync(cliSettingsPath, JSON.stringify(settings, null, 2), 'utf8');
      syncedCli = true;
    }
  } catch (e) {}

  return {
    preset: validKey,
    targetLimit: PRESET_LIMITS[validKey],
    syncedCli
  };
}
