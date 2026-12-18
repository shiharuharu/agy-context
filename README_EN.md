# Antigravity Context & Token Inspector (`agy-context`)

<p align="center">
  <img src="assets/logo-readme.svg" alt="agy-context Logo" width="96" height="96" style="vertical-align: middle;">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache 2.0"></a>
  <a href="https://github.com/q1uuuu/agy-context/releases"><img src="https://img.shields.io/github/v/release/q1uuuu/agy-context?color=blue&logo=github" alt="Release"></a>
  <a href="https://github.com/q1uuuu/agy-context"><img src="https://img.shields.io/badge/Platform-Google_Antigravity-000000.svg?logo=google" alt="Platform"></a>
  <a href="https://github.com/q1uuuu/agy-context"><img src="https://img.shields.io/badge/Architecture-Sidecar%20%2B%20MCP%20App-6366f1.svg" alt="Architecture"></a>
  <a href="https://github.com/q1uuuu/agy-context"><img src="https://img.shields.io/badge/Node.js-%3E%3D18.0-339933.svg?logo=node.js" alt="Node.js"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> | <b>English</b> · <a href="GUIDE.md">📖 User Manual (中文说明书)</a>
</p>

A high-performance context diagnostics, real-time multi-task monitoring, multi-agent orchestration Kanban, token billing analytics, and context window unlocking suite engineered for **Google Antigravity**.

Dual-surface architecture:
1. **Full-Page Dashboard (Left Sidebar MCP App)**: 365-day activity heatmap, real-time multi-task monitor + 4-column orchestration Kanban (SVG DAG topology, `.agents/product.yaml` product tree, supervised/autonomous modes, zero-token `fs.watch` wakeup), global token & cost drill-down, multi-account quota matrix & snapshot switcher, and one-click Desktop/CLI context window unlocker.
2. **Auxiliary Pane Sidecar (Right Sidebar)**: Always-on, zero-prompt-overhead inspector showing live context saturation, 3D/4D composition breakdown, turn-by-turn context velocity curve, and compaction/trimming markers.

---

## 📸 Screenshots Showcase

### 1. Full-Screen Dashboard (Left Sidebar MCP App)

<p align="center">
  <img src="assets/screenshots/dash-overview.png" alt="Overview Dashboard" width="100%">
</p>
<p align="center">
  <em>Figure 1: Left Sidebar MCP App Overview — 365-day activity heatmap, live task & Epic feed, monthly spend trend, and yearly Top 5 models</em>
</p>

<table width="100%">
  <tr>
    <td width="50%" align="center"><b>Multi-Task Monitor Kanban</b></td>
    <td width="50%" align="center"><b>Global Usage & Cost Analytics</b></td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/dash-tasks.png" alt="Multi-Task Monitor Kanban"></td>
    <td><img src="assets/screenshots/dash-analytics.png" alt="Global Usage & Cost Analytics"></td>
  </tr>
  <tr>
    <td align="center"><em>Tracks running background sessions, subagent progress, unread completions, and one-click session jump</em></td>
    <td align="center"><em>Supports custom date ranges, interactive hourly/daily bars, prompt cache hit rate, and per-model cost breakdown</em></td>
  </tr>
  <tr>
    <td width="50%" align="center"><b>Multi-Account Quota & Snapshots</b></td>
    <td width="50%" align="center"><b>Context Unlocker & System Management</b></td>
  </tr>
  <tr>
    <td><img src="assets/screenshots/dash-accounts.png" alt="Multi-Account Quota & Snapshots"></td>
    <td><img src="assets/screenshots/dash-system.png" alt="Context Unlocker & System Management"></td>
  </tr>
  <tr>
    <td align="center"><em>Displays 5-hour / weekly reset countdowns, saved account snapshots, and seamless credential switching</em></td>
    <td align="center"><em>Unlocks 256K implicit limit, manages 256K/512K/900K presets, and supports one-click OTA hot upgrades</em></td>
  </tr>
</table>

---

### 2. Auxiliary Pane Sidecar (Right Sidebar)

<table width="100%">
  <tr>
    <td width="33%" align="center"><b>Context Curve & Compaction Markers</b></td>
    <td width="33%" align="center"><b>Composition & Tool Breakdown</b></td>
    <td width="33%" align="center"><b>Account Quotas & OTA Updates</b></td>
  </tr>
  <tr>
    <td valign="top"><img src="assets/screenshots/side-session.png" alt="Session Context Curve"></td>
    <td valign="top"><img src="assets/screenshots/side-breakdown.png" alt="Breakdown and Tools"></td>
    <td valign="top"><img src="assets/screenshots/side-update.png" alt="Updates and Hot Reload"></td>
  </tr>
  <tr>
    <td align="center"><em>Circular saturation gauge, turn velocity curve, and compaction detection</em></td>
    <td align="center"><em>System prompt, tool definitions, chat breakdown, and tool invocation stats</em></td>
    <td align="center"><em>Live release notes and cross-platform atomic hot reload</em></td>
  </tr>
</table>

---

## ⚡ Key Features

### 1. Full-Page MCP App Dashboard (Left Sidebar)
* **365-Day Activity Heatmap**:
  - Scans all local conversation archives to render a GitHub-style 365-day monochrome heatmap with current streak, longest streak, daily active average, and annual token totals.
  - Hover any cell to view exact generation count, input/output tokens, prompt cache hit rate, and estimated API cost; click any active day to drill into its hourly breakdown.
* **Multi-Task Monitor & Orchestration Kanban**:
  - **Live Monitor**: Captures running sessions, live `steps` checklists, current `focus`, subagent concurrency, and per-session cost estimates, plus a dedicated Completed · Unread column with one-click jump & mark-read actions.
  - **Orchestration Board & SVG DAG**: Powered by built-in zero-native-compile `node:sqlite` per project (`.agents/agy-orchestrator/tasks.sqlite`), featuring a 4-column drag-and-drop Kanban (`To Do` / `Running` / `Review` / `Done ≤5d`) + Archive drawer, cycle detection, file-`scope` conflict avoidance, mandatory `UI Design → Implementation` split, pre-execution verification gates, default **Supervised Mode** (holds completions in `Review` with locked scope until human approval, toggleable to Autonomous Mode), Markdown plan/walkthrough drawers with 3 one-click follow-up card buttons, clipboard image attachments, Git-tracked `.agents/product.yaml` product tree, and zero-token `orch-watch.mjs` local `fs.watch` wakeups.
  - **Dual-State Telemetry Reconciliation**: Joins orchestration cards with native Antigravity subagent telemetry in memory, automatically flagging stalled sessions (`⚠️ 会话已中断` after >2 min idle) with one-click session jump, context diagnostics, or requeue.
* **Multi-Interval Global Usage Analytics**:
  - Supports **Today / Yesterday / 3D / 7D / 30D / Custom Date Range** queries.
  - 8 core metrics: total tokens, input, output, prompt cache hit ratio, estimated API cost, TTFT, output throughput (`tok/s`), and average input size.
  - Interactive histograms, Token/Cost Donut chart, and sortable per-model breakdown table.
* **Multi-Account Quota Matrix & Snapshots**:
  - Tracks **5-hour** and **Weekly** remaining percentages and reset countdowns across model groups.
  - Stores local account snapshots with custom aliases and smooth credential switching.
* **Context Window Unlocker & OTA Updater**:
  - Inspects desktop Language Server and `agy` CLI unlock states, supports **`256K`**, **`512K`**, and **`900K`** preset budgets with automatic SHA-256 backups and one-click restore.
  - Built-in OTA updater checks GitHub Releases and performs atomic replacement + live service reload.

### 2. Auxiliary Pane Sidecar (Right Sidebar)
* **Exact Session Context Gauge**: Connects to Language Server telemetry with seamless local transcript fallback (`>60%` warning / `>80%` critical).
* **Streaming Performance Strip**: Compact TTFT, body speed, total throughput, and cumulative latency.
* **Token Velocity Curve**: Smooth SVG area chart highlighting historical peaks, model switches, and automatic compaction events.
* **Composition & Tool Stats**: Breaks down System Prompt, Tools, User, and Model shares alongside per-tool call frequencies and token estimates.

---

## 🛠️ Requirements

* **Host Application**: Google Antigravity
* **Node.js**: `>= 18.0` (uses Antigravity's embedded `node:sqlite` at runtime; optional system `sqlite3` when running standalone in terminal)
* **Python 3**: Required only when applying binary context-window unlocking patches (`scripts/agy-patch.py`)

---

## 🚀 Quick Start

Clone or download this repository and run the installer for your OS from the project root:

### Windows (PowerShell)
```powershell
.\install.ps1
```

### macOS / Linux (Terminal)
```bash
chmod +x install.sh && ./install.sh
```

> **The installer automatically performs**:
> 1. Local storage, database, and runtime pre-flight checks.
> 2. Copies the lean runtime plugin bundle into `~/.gemini/config/plugins/agy-context`.
> 3. Notifies the running Antigravity Language Server to hot-reload the Sidecar and MCP App server.

---

## 💡 How to Open & Use

1. **Full-Screen Dashboard (MCP App)**:
   - Click **Context Inspector** under **Plugins** in the left sidebar;
   - Or invoke `/mcp open_context_dashboard` in any conversation.
2. **Right Auxiliary Pane (Sidecar)**:
   - Click the top-right `...` menu -> **`Extensions >`** -> **`Context Usage`**;
   - Or click the in-chat protocol link: `[⚡ Open Context Inspector](sidecar://agy-context/context-panel/)`.

---

## 💰 Custom Model Pricing (Optional)

Built-in rates are aligned with OpenRouter pricing (covering Gemini 4 Neon / Carbon / Argon / Hydrogen, Claude Sonnet/Opus 5.5 / 4.6, GPT-OSS, etc.). To override or add private models, create or edit `~/.gemini/antigravity/pricing_config.json` (USD / 1M tokens):

```json
{
  "rates": {
    "gemini-4-neon": { "input": 3.00, "output": 15.00, "cached": 0.15 },
    "claude-sonnet-5-5-high": { "input": 3.00, "output": 15.00, "cached": 0.30 },
    "my-custom-model": { "input": 1.00, "output": 5.00, "cached": 0.10 }
  }
}
```

---

## 🗑️ Clean Uninstall

Run the uninstaller from the repository or installed plugin directory:

* **Windows**: `.\uninstall.ps1`
* **macOS / Linux**: `./uninstall.sh`

> [!TIP]
> If you previously unlocked the context limit, click **Restore Backup** in the dashboard System tab before uninstalling to restore the original official binaries.

---

## 📄 License & Credits

* **Author**: [q1u](https://github.com/q1uuuu)
* **Repository**: [https://github.com/q1uuuu/agy-context](https://github.com/q1uuuu/agy-context)
* **License**: [Apache License 2.0](LICENSE)
* **Acknowledgements**: Thanks to the [Linuxdo](https://linux.do) community for feedback and support.
