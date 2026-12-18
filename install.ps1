# ==============================================================================
# Antigravity Context & Token Inspector (agy-context) Installer for Windows
# ==============================================================================

$ErrorActionPreference = "Stop"

$userDir = $env:USERPROFILE
$targetPluginDir = Join-Path $userDir ".gemini\config\plugins\agy-context"
$legacySidecarDir = Join-Path $userDir ".gemini\config\sidecars\agy-context"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "  Antigravity Context & Token Inspector (agy-context) Installer  " -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host ""

# 1. Environment Pre-flight Check
Write-Host "[1/4] Running Environment Pre-flight Check..." -ForegroundColor Yellow

# 1.1 Check Antigravity host directories & storage
$geminiDir = Join-Path $userDir ".gemini"
$antigravityDir = Join-Path $geminiDir "antigravity"
$convDir = Join-Path $antigravityDir "conversations"

if (Test-Path $convDir) {
    $dbCount = (Get-ChildItem -Path $convDir -Filter "*.db" -ErrorAction SilentlyContinue).Count
    Write-Host "      [OK] Antigravity Conversation Storage: $dbCount database(s) found" -ForegroundColor Green
} elseif (Test-Path $antigravityDir) {
    Write-Host "      [INFO] Antigravity Storage: Initialized (conversation databases will appear after first chat)" -ForegroundColor Gray
} else {
    Write-Host "      [INFO] Antigravity directory (~/.gemini/antigravity) will be auto-created on launch" -ForegroundColor Gray
}

# 1.2 Check Antigravity Embedded Runtime & SQLite Engine
$agyNodePath = Join-Path $env:APPDATA "Antigravity\bin\agy-node.cmd"
$hasWinSqlite = Test-Path "$env:SystemRoot\System32\winsqlite3.dll"
$hasSqliteCli = [bool](Get-Command sqlite3 -ErrorAction SilentlyContinue)

if (Test-Path $agyNodePath) {
    Write-Host "      [OK] Antigravity Embedded Node (agy-node): Detected (node:sqlite enabled)" -ForegroundColor Green
} else {
    Write-Host "      [INFO] Antigravity runtime (agy-node) will be linked automatically by the IDE" -ForegroundColor Gray
}

if ($hasWinSqlite) {
    Write-Host "      [OK] Windows Native SQLite (winsqlite3.dll): Available (Zero-dependency fallback ready)" -ForegroundColor Green
} elseif ($hasSqliteCli) {
    Write-Host "      [OK] System sqlite3 CLI: Found in PATH" -ForegroundColor Green
} else {
    Write-Host "      [WARN] Neither winsqlite3.dll nor sqlite3 CLI found in System32/PATH." -ForegroundColor DarkYellow
    Write-Host "             Note: If running outside Antigravity, you can optionally install sqlite3 (e.g. winget install sqlite.sqlite)." -ForegroundColor DarkYellow
}

# 2. Build (if source edited) & Install Lean Runtime Plugin Bundle
Write-Host "[2/4] Installing Plugin Bundle..." -ForegroundColor Yellow

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$buildScript = Join-Path $scriptDir "scripts\build-mcp-app.mjs"
$srcDir = Join-Path $scriptDir "mcp-app\src"
$dashOut = Join-Path $scriptDir "mcp-app\dashboard.html"

if ($nodeCmd -and (Test-Path $buildScript) -and (Test-Path $srcDir)) {
    $needsBuild = -not (Test-Path $dashOut)
    if (-not $needsBuild) {
        $outTime = (Get-Item $dashOut).LastWriteTimeUtc
        $srcFiles = @(Get-ChildItem -Path $srcDir -File -Recurse -ErrorAction SilentlyContinue)
        $themeCss = Join-Path $scriptDir "assets\theme.css"
        if (Test-Path $themeCss) { $srcFiles += (Get-Item $themeCss) }
        $liteSdk = Join-Path $scriptDir "mcp-app\vendor\ext-apps-lite.mjs"
        if (Test-Path $liteSdk) { $srcFiles += (Get-Item $liteSdk) }
        foreach ($sf in $srcFiles) {
            if ($sf.LastWriteTimeUtc -gt $outTime) {
                $needsBuild = $true
                break
            }
        }
    }
    if ($needsBuild) {
        Write-Host "      [INFO] Rebuilding mcp-app/dashboard.html from source..." -ForegroundColor Gray
        & node $buildScript
    }
}

$samePluginDir = ($scriptDir.TrimEnd('\/') -eq $targetPluginDir.TrimEnd('\/'))
if (-not $samePluginDir) {
    $subDirs = @("assets", "mcp-app", "rules", "scripts", "skills\agy-task-loop", "sidecars\context-panel")
    foreach ($sd in $subDirs) {
        New-Item -ItemType Directory -Force -Path (Join-Path $targetPluginDir $sd) | Out-Null
    }

    # Copy top-level manifests, docs & lifecycle scripts
    foreach ($f in @("plugin.json", "mcp_config.json", "LICENSE", "README.md", "README_EN.md", "GUIDE.md", "install.ps1", "install.sh", "uninstall.ps1", "uninstall.sh")) {
        $srcFile = Join-Path $scriptDir $f
        if (Test-Path $srcFile) {
            Copy-Item -Path $srcFile -Destination (Join-Path $targetPluginDir $f) -Force
        }
    }

    # Copy runtime logo & shared theme CSS
    $logoSvg = Join-Path $scriptDir "assets\logo.svg"
    if (Test-Path $logoSvg) {
        Copy-Item -Path $logoSvg -Destination (Join-Path $targetPluginDir "assets\logo.svg") -Force
    }
    $themeCssSrc = Join-Path $scriptDir "assets\theme.css"
    if (Test-Path $themeCssSrc) {
        Copy-Item -Path $themeCssSrc -Destination (Join-Path $targetPluginDir "assets\theme.css") -Force
    }

    # Copy compiled single-file MCP App dashboard only (skip src/ and vendor/)
    if (Test-Path $dashOut) {
        Copy-Item -Path $dashOut -Destination (Join-Path $targetPluginDir "mcp-app\dashboard.html") -Force
    }

    # Copy Sidecar runtime files
    foreach ($f in @("index.html", "server.mjs", "sidecar.json")) {
        $srcFile = Join-Path $scriptDir "sidecars\context-panel\$f"
        if (Test-Path $srcFile) {
            Copy-Item -Path $srcFile -Destination (Join-Path $targetPluginDir "sidecars\context-panel\$f") -Force
        }
    }

    # Copy runtime scripts only (exclude build scripts and __pycache__)
    $scriptFiles = Get-ChildItem -Path (Join-Path $scriptDir "scripts") -File -ErrorAction SilentlyContinue |
        Where-Object { ($_.Extension -in ".mjs", ".py", ".ps1") -and ($_.Name -notlike "build-*.mjs") }
    foreach ($sf in $scriptFiles) {
        Copy-Item -Path $sf.FullName -Destination (Join-Path $targetPluginDir "scripts\$($sf.Name)") -Force
    }

    # Copy rules & skills
    $rulesDir = Join-Path $scriptDir "rules"
    if (Test-Path $rulesDir) {
        Copy-Item -Path (Join-Path $rulesDir "*") -Destination (Join-Path $targetPluginDir "rules") -Recurse -Force -ErrorAction SilentlyContinue
    }
    $skillsDir = Join-Path $scriptDir "skills"
    if (Test-Path $skillsDir) {
        Copy-Item -Path (Join-Path $skillsDir "*") -Destination (Join-Path $targetPluginDir "skills") -Recurse -Force -ErrorAction SilentlyContinue
    }

    # Clean obsolete / dev-only leftovers from older installations
    $obsoletePaths = @(
        "sidecars\context-panel\scripts",
        "scripts\__pycache__",
        "scripts\build-artifact.mjs",
        "scripts\build-mcp-app.mjs",
        "mcp-app\src",
        "mcp-app\vendor",
        "assets\preview.jpg",
        "assets\preview-modal.jpg",
        "assets\logo.png",
        "assets\logo-readme.svg"
    )
    foreach ($obs in $obsoletePaths) {
        $obsFull = Join-Path $targetPluginDir $obs
        if (Test-Path $obsFull) {
            Remove-Item -Path $obsFull -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    Write-Host "      [OK] Lean runtime plugin bundle installed to: $targetPluginDir" -ForegroundColor Green
} else {
    foreach ($obs in @("sidecars\context-panel\scripts", "scripts\__pycache__")) {
        $obsFull = Join-Path $targetPluginDir $obs
        if (Test-Path $obsFull) {
            Remove-Item -Path $obsFull -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    Write-Host "      [OK] Plugin directory is current location ($targetPluginDir)" -ForegroundColor Green
}

# 3. Clean Legacy Standalone Sidecar (Avoid duplicate menu items)
Write-Host "[3/4] Checking for legacy standalone sidecar configurations..." -ForegroundColor Yellow
if (Test-Path $legacySidecarDir) {
    Remove-Item -Path $legacySidecarDir -Recurse -Force
    Write-Host "      [OK] Cleaned legacy standalone sidecar to prevent duplicate items." -ForegroundColor Green
} else {
    Write-Host "      [OK] No duplicate sidecar detected." -ForegroundColor Green
}

# 4. Live Hot-Reload Sidecar (DISABLE -> ENABLE) & MCP Dashboard Server (RefreshMcpServers)
Write-Host "[4/4] Reloading Antigravity Sidecar & MCP Dashboard Server..." -ForegroundColor Yellow

$appDataBase = if ($env:ANTIGRAVITY_APP_DATA_DIR) { $env:ANTIGRAVITY_APP_DATA_DIR } else { $antigravityDir }
$pluginDataDir = Join-Path $appDataBase "plugin_data\agy-context"
New-Item -ItemType Directory -Force -Path $pluginDataDir | Out-Null
[System.IO.File]::WriteAllText(
    (Join-Path $pluginDataDir "pending-mcp-refresh.flag"),
    ([DateTimeOffset]::UtcNow.ToString("o") + "`n"),
    [System.Text.UTF8Encoding]::new($false)
)

function Restart-AntigravityServices {
    param([string]$SidecarId = "agy-context/context-panel")

    # Path A: Unified Node reload helper (env -> main.log -> Sidecar bridge + delayed wait after uninstall/install)
    $updaterPath = Join-Path $targetPluginDir "scripts\updater.mjs"
    if ($nodeCmd -and (Test-Path $updaterPath)) {
        try {
            $fileUri = ([System.Uri]$updaterPath).AbsoluteUri
            $out = & node --no-warnings -e "import(process.argv[1]).then(m=>m.reloadPluginServices({mode:'restart',waitForSidecarMs:12000})).then(r=>console.log(JSON.stringify(r||{ok:false}))).catch(e=>console.log(JSON.stringify({ok:false,reason:e&&e.message||'error'})))" $fileUri 2>$null
            if ($out) {
                $parsed = $out | ConvertFrom-Json -ErrorAction SilentlyContinue
                if ($parsed -and $parsed.ok) {
                    return @{ Success = $true; Method = $parsed.method }
                }
            }
        } catch {}
    }

    # Path B: Direct Windows language_server.exe discovery fallback
    $lsPort = $null
    $token = $null
    if ($env:ANTIGRAVITY_LS_ADDRESS -and $env:ANTIGRAVITY_CSRF_TOKEN) {
        $lsPort = ($env:ANTIGRAVITY_LS_ADDRESS -split ":")[-1]
        $token = $env:ANTIGRAVITY_CSRF_TOKEN
    }
    if (-not $lsPort -or -not $token) {
        $proc = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like "*language_server.exe*" } |
            Select-Object -First 1
        if ($proc) {
            if ($proc.CommandLine -match '--csrf_token\s+([^\s]+)') {
                $token = $matches[1]
            }
            $conns = Get-NetTCPConnection -OwningProcess $proc.ProcessId -State Listen -ErrorAction SilentlyContinue |
                Where-Object { $_.LocalAddress -eq '127.0.0.1' }
            foreach ($c in $conns) {
                try {
                    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$($c.LocalPort)/healthz" -TimeoutSec 1 -ErrorAction Stop
                    if ($h.status -eq "ok") {
                        $lsPort = $c.LocalPort
                        break
                    }
                } catch {}
            }
        }
    }

    if ($lsPort -and $token) {
        try {
            $headers = @{
                "Content-Type" = "application/json"
                "Connect-Protocol-Version" = "1"
                "x-codeium-csrf-token" = $token
            }
            try {
                $disBody = (@{ sidecarId = $SidecarId; action = "SIDECAR_ACTION_DISABLE" } | ConvertTo-Json)
                $null = Invoke-RestMethod -Uri "http://127.0.0.1:$lsPort/exa.language_server_pb.LanguageServerService/ManageSidecar" -Method Post -Headers $headers -Body $disBody -TimeoutSec 3 -ErrorAction SilentlyContinue
                Start-Sleep -Milliseconds 650
            } catch {}
            $enBody = (@{ sidecarId = $SidecarId; action = "SIDECAR_ACTION_ENABLE" } | ConvertTo-Json)
            $null = Invoke-RestMethod -Uri "http://127.0.0.1:$lsPort/exa.language_server_pb.LanguageServerService/ManageSidecar" -Method Post -Headers $headers -Body $enBody -TimeoutSec 3 -ErrorAction Stop
            try {
                $null = Invoke-RestMethod -Uri "http://127.0.0.1:$lsPort/exa.language_server_pb.LanguageServerService/RefreshMcpServers" -Method Post -Headers $headers -Body "{}" -TimeoutSec 3 -ErrorAction Stop
                Remove-Item -LiteralPath (Join-Path $pluginDataDir "pending-mcp-refresh.flag") -Force -ErrorAction SilentlyContinue
            } catch {
                try {
                    $mcpBody = (@{ serverName = "agy-context_dashboard" } | ConvertTo-Json)
                    $null = Invoke-RestMethod -Uri "http://127.0.0.1:$lsPort/exa.language_server_pb.LanguageServerService/RefreshMcpServers" -Method Post -Headers $headers -Body $mcpBody -TimeoutSec 3 -ErrorAction Stop
                    Remove-Item -LiteralPath (Join-Path $pluginDataDir "pending-mcp-refresh.flag") -Force -ErrorAction SilentlyContinue
                } catch {}
            }
            return @{ Success = $true; Method = "win-ls-rpc" }
        } catch {
            return @{ Success = $false; Error = $_.Exception.Message }
        }
    }
    return @{ Success = $false; Reason = "NotRunning" }
}

$actResult = Restart-AntigravityServices -SidecarId "agy-context/context-panel"
if ($actResult.Success) {
    Write-Host "      [OK] Sidecar restarted (DISABLE -> ENABLE) & MCP server 'agy-context_dashboard' refreshed ($($actResult.Method))." -ForegroundColor Green
} elseif ($actResult.Reason -eq "NotRunning") {
    Write-Host "      [INFO] Antigravity is not currently running (or upgrading from an older version without reload bridge)." -ForegroundColor Gray
    Write-Host "             Restart Antigravity once or refresh 'agy-context_dashboard' in MCP Servers settings." -ForegroundColor Gray
} else {
    Write-Host "      [WARN] Could not reload live ($($actResult.Error)). Restart Antigravity to load the new version." -ForegroundColor DarkYellow
}

Write-Host ""
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "  Installation Completed Successfully!                           " -ForegroundColor Green
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "How to Open & View (if already open, close & reopen the tab to load latest UI):" -ForegroundColor White
Write-Host "  1. Full-Screen Dashboard: Left Sidebar -> 'Plugins' -> 'Context Inspector'" -ForegroundColor Cyan
Write-Host "  2. Right Side Panel: Top-right '...' menu -> 'Extensions >' -> 'Context Usage'" -ForegroundColor Cyan
Write-Host "  3. Or click the in-chat link: [Open Context Inspector](sidecar://agy-context/context-panel/)" -ForegroundColor Cyan
Write-Host ""
