/**
 * @fileoverview Local disk cache for Google Fonts stylesheet CSS.
 * Eliminates render-blocking `<link rel="stylesheet">` stalls inside isolated
 * MCP App iframes and Sidecar webviews while keeping `.woff2` loading async via
 * `font-display: swap` + `unicode-range` subsetting.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';

export const GOOGLE_FONTS_CSS_URL =
  'https://fonts.googleapis.com/css2?family=Google+Sans:ital,wght@0,400..700;1,400..700&family=Google+Sans+Code:ital,wght@0,300..800;1,300..800&family=Google+Sans+Flex:ROND,opsz,slnt,wdth,wght@0..100,6..144,-10..0,92..100,100..1000&family=Noto+Sans+SC:wght@400..700&display=swap';

const CACHE_MARKER = '/* agy-fonts-v1 */';
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
const FETCH_TIMEOUT_MS = 6000;
const MAX_CSS_BYTES = 512 * 1024;
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

let inFlightRefresh = null;

export function getGoogleFontsCachePath() {
  const appDataDir = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
  return path.join(appDataDir, 'plugin_data', 'agy-context', 'google-fonts.css');
}

function isValidCachedCss(css) {
  return (
    typeof css === 'string' &&
    css.startsWith(CACHE_MARKER) &&
    css.includes('@font-face') &&
    !css.toLowerCase().includes('</style')
  );
}

/**
 * Synchronously reads cached Google Fonts CSS from disk without touching network.
 * @returns {{ css: string, stale: boolean, mtimeMs: number } | null}
 */
export function readCachedGoogleFontsCss() {
  const cachePath = getGoogleFontsCachePath();
  try {
    const st = fs.statSync(cachePath);
    if (!st.isFile() || st.size === 0 || st.size > MAX_CSS_BYTES) return null;
    const css = fs.readFileSync(cachePath, 'utf8');
    if (!isValidCachedCss(css)) return null;
    return {
      css,
      stale: (Date.now() - st.mtimeMs) > CACHE_TTL_MS,
      mtimeMs: st.mtimeMs
    };
  } catch {
    return null;
  }
}

function fetchCssText(url, redirectsLeft = 2) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': CHROME_UA,
          'Accept': 'text/css,*/*;q=0.1'
        },
        timeout: FETCH_TIMEOUT_MS
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          fetchCssText(nextUrl, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const chunks = [];
        let bytes = 0;
        res.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > MAX_CSS_BYTES) {
            req.destroy(new Error('Google Fonts CSS exceeds size limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Google Fonts CSS fetch timeout')));
    req.on('error', reject);
  });
}

/**
 * Fetches Google Fonts CSS in the background and atomically persists it to disk.
 * Never throws; returns true if the cache was updated.
 * @returns {Promise<boolean>}
 */
export function refreshGoogleFontsCssAsync() {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    try {
      const body = await fetchCssText(GOOGLE_FONTS_CSS_URL);
      if (!body || !body.includes('@font-face') || body.toLowerCase().includes('</style')) {
        return false;
      }
      const content = `${CACHE_MARKER}\n${body.trim()}\n`;
      const cachePath = getGoogleFontsCachePath();
      const dir = path.dirname(cachePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${cachePath}.tmp.${process.pid}.${Date.now()}`;
      try {
        fs.writeFileSync(tmpPath, content, 'utf8');
        fs.renameSync(tmpPath, cachePath);
      } catch (err) {
        if (fs.existsSync(tmpPath)) {
          try { fs.unlinkSync(tmpPath); } catch {}
        }
        throw err;
      }
      return true;
    } catch {
      return false;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

/**
 * Returns cached Google Fonts CSS immediately for HTML inlining and triggers a
 * background refresh when missing or expired.
 * @returns {{ css: string, mtimeMs: number }}
 */
export function getGoogleFontsCssForHtml() {
  const cached = readCachedGoogleFontsCss();
  if (!cached || cached.stale) {
    refreshGoogleFontsCssAsync().catch(() => {});
  }
  return {
    css: cached ? cached.css : '',
    mtimeMs: cached ? cached.mtimeMs : 0
  };
}
