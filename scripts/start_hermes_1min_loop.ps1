# Launch the Hermes 1-Minute Autonomous Auto-Fix & Deploy Pipeline
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\start_hermes_1min_loop.ps1
# Optional environment variables (or set in .env):
#   $env:RENDER_API_KEY      = "rnd_..."
#   $env:RENDER_SERVICE_ID   = "srv-..."
#   $env:RENDER_DEPLOY_HOOK  = "https://api.render.com/deploy/srv-...?key=..."
#   $env:HERMES_AI_COMMAND   = "hermes run --prompt"

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

$PythonExe = Join-Path $RepoRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $PythonExe)) {
    $PythonExe = "python"
}

Write-Host "Starting Hermes 1-Minute Autonomous Pipeline in $RepoRoot ..." -ForegroundColor Cyan
& $PythonExe scripts\hermes_autonomous_pipeline.py --daemon
