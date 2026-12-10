# scripts/run_daily_auto_recover.ps1
# Daily 07:10 AM ICT auto-recovery: pushes any deferred Dec 9-10 JSON once, then recovers full yesterday via Telethon -> Cloudflare D1.
$ErrorActionPreference = "Continue"
Set-Location "d:\Bot\telegram_sa_location_alert_bot"
$py = "C:\Users\User\AppData\Local\Programs\Python\Python312\python.exe"
$log = "d:\Bot\telegram_sa_location_alert_bot\private-data\auto_recover.log"

$stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
Add-Content -Path $log -Value "=== Auto-Recover Run $stamp ==="

$pending = "d:\Bot\telegram_sa_location_alert_bot\private-data\recovered_2026-12-09_10.json"
if (Test-Path $pending) {
    & $py scripts\recover_to_cloudflare_d1.py --push-only $pending *>> $log
    if ($LASTEXITCODE -eq 0) {
        Rename-Item -Path $pending -NewName "recovered_2026-12-09_10.pushed.json" -Force
    }
}

& $py scripts\recover_to_cloudflare_d1.py --yesterday *>> $log
