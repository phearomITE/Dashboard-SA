# Launch the Hermes 1-Minute Autonomous Auto-Fix & Deploy Pipeline
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\start_hermes_1min_loop.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\start_hermes_1min_loop.ps1 -Once
# Optional environment variables (or set in .env):
#   $env:RENDER_API_KEY      = "rnd_..."
#   $env:RENDER_SERVICE_ID   = "srv-..."
#   $env:RENDER_DEPLOY_HOOK  = "https://api.render.com/deploy/srv-...?key=..."
#   $env:HERMES_AI_COMMAND   = "hermes run --prompt"

param(
    [switch]$Once,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

$Candidates = @(
    (Join-Path $RepoRoot ".venv\Scripts\python.exe"),
    "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe",
    "python"
)

$PythonExe = $null
foreach ($cand in $Candidates) {
    if ($cand -eq "python" -or (Test-Path $cand)) {
        try {
            & $cand -c "import httpx, sqlalchemy, pydantic_settings" 2>$null
            if ($LASTEXITCODE -eq 0) {
                $PythonExe = $cand
                break
            }
        } catch {
            continue
        }
    }
}

if (-not $PythonExe) {
    Write-Error "No Python interpreter found with httpx, sqlalchemy, and pydantic_settings installed. Run: pip install -r requirements.txt"
    exit 1
}

$ArgsList = @("scripts\hermes_autonomous_pipeline.py")
if (-not $Once) { $ArgsList += "--daemon" }
if ($DryRun) { $ArgsList += "--dry-run" }

Write-Host "Starting Hermes 1-Minute Autonomous Pipeline in $RepoRoot using $PythonExe ..." -ForegroundColor Cyan
& $PythonExe @ArgsList
