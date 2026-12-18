#!/usr/bin/env bash
# ==============================================================================
# Antigravity Context & Token Inspector (agy-context) Installer for macOS/Linux
# ==============================================================================
set -e

USER_DIR="${HOME}"
TARGET_PLUGIN_DIR="${USER_DIR}/.gemini/config/plugins/agy-context"
LEGACY_SIDECAR_DIR="${USER_DIR}/.gemini/config/sidecars/agy-context"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "================================================================="
echo "  Antigravity Context & Token Inspector (agy-context) Installer  "
echo "================================================================="
echo ""

# 1. Environment Pre-flight Check
echo "[1/4] Running Environment Pre-flight Check..."

# 1.1 Check Antigravity host directories & storage
CONV_DIR="${USER_DIR}/.gemini/antigravity/conversations"
if [ -d "${CONV_DIR}" ]; then
  DB_COUNT=$(find "${CONV_DIR}" -name "*.db" 2>/dev/null | wc -l | tr -d ' ')
  echo "      [OK] Antigravity Conversation Storage: ${DB_COUNT} database(s) found"
elif [ -d "${USER_DIR}/.gemini/antigravity" ]; then
  echo "      [INFO] Antigravity Storage: Initialized (conversation databases will appear after first chat)"
else
  echo "      [INFO] Antigravity directory (~/.gemini/antigravity) will be auto-created on launch"
fi

# 1.2 Check SQLite Engine
if command -v sqlite3 >/dev/null 2>&1; then
  SQLITE_VER=$(sqlite3 --version | awk '{print $1}')
  echo "      [OK] System sqlite3 CLI: Found (${SQLITE_VER})"
else
  echo "      [INFO] sqlite3 CLI not found in PATH."
  echo "             Antigravity's embedded node:sqlite will be used as the primary engine."
  echo "             (Optional: If running outside Antigravity, install via 'brew install sqlite' or 'apt install sqlite3')"
fi

# 2. Build (if source edited) & Install Lean Runtime Plugin Bundle
echo "[2/4] Installing Plugin Bundle..."

# 2.1 Rebuild mcp-app/dashboard.html automatically if source files are newer
if [ -f "${SCRIPT_DIR}/scripts/build-mcp-app.mjs" ] && [ -d "${SCRIPT_DIR}/mcp-app/src" ] && command -v node >/dev/null 2>&1; then
  NEEDS_BUILD=0
  DASH_OUT="${SCRIPT_DIR}/mcp-app/dashboard.html"
  if [ ! -f "${DASH_OUT}" ]; then
    NEEDS_BUILD=1
  else
    for src_file in "${SCRIPT_DIR}/mcp-app/src/"* "${SCRIPT_DIR}/mcp-app/src/modules/"* "${SCRIPT_DIR}/assets/theme.css" "${SCRIPT_DIR}/mcp-app/vendor/ext-apps-lite.mjs"; do
      if [ -f "${src_file}" ] && [ "${src_file}" -nt "${DASH_OUT}" ]; then
        NEEDS_BUILD=1
        break
      fi
    done
  fi
  if [ "${NEEDS_BUILD}" -eq 1 ]; then
    echo "      [INFO] Rebuilding mcp-app/dashboard.html from source..."
    node "${SCRIPT_DIR}/scripts/build-mcp-app.mjs"
  fi
fi

if [ "${SCRIPT_DIR}" != "${TARGET_PLUGIN_DIR}" ]; then
  mkdir -p "${TARGET_PLUGIN_DIR}/assets" \
           "${TARGET_PLUGIN_DIR}/mcp-app" \
           "${TARGET_PLUGIN_DIR}/rules" \
           "${TARGET_PLUGIN_DIR}/scripts" \
           "${TARGET_PLUGIN_DIR}/skills/agy-task-loop" \
           "${TARGET_PLUGIN_DIR}/sidecars/context-panel"

  # Copy top-level manifests, docs & lifecycle scripts
  for f in plugin.json mcp_config.json LICENSE README.md README_EN.md GUIDE.md install.sh install.ps1 uninstall.sh uninstall.ps1; do
    if [ -f "${SCRIPT_DIR}/${f}" ]; then
      cp -f "${SCRIPT_DIR}/${f}" "${TARGET_PLUGIN_DIR}/${f}"
    fi
  done
  chmod +x "${TARGET_PLUGIN_DIR}/install.sh" "${TARGET_PLUGIN_DIR}/uninstall.sh" 2>/dev/null || true

  # Copy runtime logo & shared theme CSS (skip README preview images and unused PNGs)
  if [ -f "${SCRIPT_DIR}/assets/logo.svg" ]; then
    cp -f "${SCRIPT_DIR}/assets/logo.svg" "${TARGET_PLUGIN_DIR}/assets/logo.svg"
  fi
  if [ -f "${SCRIPT_DIR}/assets/theme.css" ]; then
    cp -f "${SCRIPT_DIR}/assets/theme.css" "${TARGET_PLUGIN_DIR}/assets/theme.css"
  fi

  # Copy compiled single-file MCP App dashboard only (skip src/ and vendor/)
  if [ -f "${SCRIPT_DIR}/mcp-app/dashboard.html" ]; then
    cp -f "${SCRIPT_DIR}/mcp-app/dashboard.html" "${TARGET_PLUGIN_DIR}/mcp-app/dashboard.html"
  fi

  # Copy Sidecar runtime files
  for f in index.html server.mjs sidecar.json; do
    if [ -f "${SCRIPT_DIR}/sidecars/context-panel/${f}" ]; then
      cp -f "${SCRIPT_DIR}/sidecars/context-panel/${f}" "${TARGET_PLUGIN_DIR}/sidecars/context-panel/${f}"
    fi
  done

  # Copy runtime scripts only (exclude build scripts, __pycache__, and Windows-only PS1)
  for f in "${SCRIPT_DIR}/scripts/"*.mjs "${SCRIPT_DIR}/scripts/agy-patch.py"; do
    [ -f "${f}" ] || continue
    base="$(basename "${f}")"
    case "${base}" in
      build-*.mjs) continue ;;
    esac
    cp -f "${f}" "${TARGET_PLUGIN_DIR}/scripts/${base}"
  done

  # Copy rules & skills
  if [ -d "${SCRIPT_DIR}/rules" ]; then
    cp -Rf "${SCRIPT_DIR}/rules/." "${TARGET_PLUGIN_DIR}/rules/"
  fi
  if [ -d "${SCRIPT_DIR}/skills" ]; then
    cp -Rf "${SCRIPT_DIR}/skills/." "${TARGET_PLUGIN_DIR}/skills/"
  fi

  # Remove obsolete / dev-only leftovers from older installations
  rm -rf "${TARGET_PLUGIN_DIR}/sidecars/context-panel/scripts" \
         "${TARGET_PLUGIN_DIR}/scripts/__pycache__" \
         "${TARGET_PLUGIN_DIR}/scripts/build-artifact.mjs" \
         "${TARGET_PLUGIN_DIR}/scripts/build-mcp-app.mjs" \
         "${TARGET_PLUGIN_DIR}/scripts/native-token-scanner.ps1" \
         "${TARGET_PLUGIN_DIR}/mcp-app/src" \
         "${TARGET_PLUGIN_DIR}/mcp-app/vendor" \
         "${TARGET_PLUGIN_DIR}/assets/preview.jpg" \
         "${TARGET_PLUGIN_DIR}/assets/preview-modal.jpg" \
         "${TARGET_PLUGIN_DIR}/assets/logo.png" \
         "${TARGET_PLUGIN_DIR}/assets/logo-readme.svg"

  echo "      [OK] Lean runtime plugin bundle installed to: ${TARGET_PLUGIN_DIR}"
else
  rm -rf "${TARGET_PLUGIN_DIR}/sidecars/context-panel/scripts" \
         "${TARGET_PLUGIN_DIR}/scripts/__pycache__"
  echo "      [OK] Plugin directory is current location (${TARGET_PLUGIN_DIR})"
fi

# 3. Clean Legacy Standalone Sidecar (Avoid duplicate items)
echo "[3/4] Checking for legacy standalone sidecar..."
if [ -d "${LEGACY_SIDECAR_DIR}" ]; then
  rm -rf "${LEGACY_SIDECAR_DIR}"
  echo "      [OK] Cleaned legacy standalone sidecar."
else
  echo "      [OK] No duplicates found."
fi

# 4. Live Hot-Reload Sidecar (DISABLE -> ENABLE) & MCP Dashboard Server (RefreshMcpServers)
echo "[4/4] Reloading Antigravity Sidecar & MCP Dashboard Server..."
APP_DATA_BASE="${ANTIGRAVITY_APP_DATA_DIR:-${USER_DIR}/.gemini/antigravity}"
PLUGIN_DATA_DIR="${APP_DATA_BASE}/plugin_data/agy-context"
mkdir -p "${PLUGIN_DATA_DIR}"
date -u +"%Y-%m-%dT%H:%M:%SZ" > "${PLUGIN_DATA_DIR}/pending-mcp-refresh.flag" 2>/dev/null || true

RELOAD_DONE=0
if command -v node >/dev/null 2>&1 && [ -f "${TARGET_PLUGIN_DIR}/scripts/updater.mjs" ]; then
  RELOAD_OUT=$(node -e '
    import(process.argv[1])
      .then((m) => m.reloadPluginServices({ mode: "restart", waitForSidecarMs: 12000 }))
      .then((res) => console.log(JSON.stringify(res || { ok: false })))
      .catch((err) => console.log(JSON.stringify({ ok: false, reason: err?.message || "error" })));
  ' "file://${TARGET_PLUGIN_DIR}/scripts/updater.mjs" 2>/dev/null || echo '{"ok":false}')

  if echo "${RELOAD_OUT}" | grep -q '"ok":true'; then
    RELOAD_DONE=1
    METHOD=$(echo "${RELOAD_OUT}" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
    echo "      [OK] Sidecar restarted (DISABLE -> ENABLE) & MCP server 'agy-context_dashboard' refreshed via ${METHOD:-rpc}."
  fi
elif [ -n "${ANTIGRAVITY_LS_ADDRESS}" ] && [ -n "${ANTIGRAVITY_CSRF_TOKEN}" ]; then
  # Fallback when node is unavailable in PATH but LS env vars are present
  curl -sf -X POST "http://${ANTIGRAVITY_LS_ADDRESS}/exa.language_server_pb.LanguageServerService/ManageSidecar" \
    -H "Content-Type: application/json" \
    -H "Connect-Protocol-Version: 1" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{"sidecarId":"agy-context/context-panel","action":"SIDECAR_ACTION_DISABLE"}' > /dev/null 2>&1 || true
  sleep 0.65
  SC_OK=0
  MCP_OK=0
  curl -sf -X POST "http://${ANTIGRAVITY_LS_ADDRESS}/exa.language_server_pb.LanguageServerService/ManageSidecar" \
    -H "Content-Type: application/json" \
    -H "Connect-Protocol-Version: 1" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{"sidecarId":"agy-context/context-panel","action":"SIDECAR_ACTION_ENABLE"}' > /dev/null 2>&1 && SC_OK=1 || true
  if curl -sf -X POST "http://${ANTIGRAVITY_LS_ADDRESS}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" \
    -H "Content-Type: application/json" \
    -H "Connect-Protocol-Version: 1" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{}' > /dev/null 2>&1 || \
    curl -sf -X POST "http://${ANTIGRAVITY_LS_ADDRESS}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" \
    -H "Content-Type: application/json" \
    -H "Connect-Protocol-Version: 1" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{"serverName":"agy-context_dashboard"}' > /dev/null 2>&1; then
    MCP_OK=1
    rm -f "${PLUGIN_DATA_DIR}/pending-mcp-refresh.flag" 2>/dev/null || true
  fi
  if [ "${SC_OK}" -eq 1 ] || [ "${MCP_OK}" -eq 1 ]; then
    RELOAD_DONE=1
    echo "      [OK] Live reload requested via Connect RPC (Sidecar=${SC_OK}, MCP=${MCP_OK})."
  fi
fi

if [ "${RELOAD_DONE}" -eq 0 ]; then
  echo "      [INFO] Could not reach a running Antigravity Language Server from this shell."
  echo "             If Antigravity is currently open (or upgrading from an older version without reload bridge),"
  echo "             restart Antigravity once or refresh 'agy-context_dashboard' in MCP Servers settings."
fi

echo ""
echo "================================================================="
echo "  Installation Completed Successfully!                           "
echo "================================================================="
echo ""
echo "How to Open (if already open, close & reopen the tab to see latest UI):"
echo "  1. Full-Screen Dashboard: Left Sidebar -> 'Plugins' -> 'Context Inspector'"
echo "  2. Right Side Panel: Top-right '...' -> 'Extensions >' -> 'Context Usage'"
echo "  3. In-chat link: sidecar://agy-context/context-panel/"
echo ""
