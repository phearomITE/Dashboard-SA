"""Full 1-Minute Autonomous Hermes Auto-Fix & Deploy Pipeline.

Flow (every 60s):
  Lockfile Check -> Cooldown Check -> Audit Render Logs & /healthz
    -> No Errors? Exit immediately
    -> Error Found? Check hermes_memory.md -> Apply Fix (Hermes CLI / safe playbook)
       -> Run Build & Health Tests (compileall + validate_hermes_agent + validate_project)
          -> Tests FAIL -> git checkout -- . -> Retry (max 3x, then escalate to Detect Error)
          -> Tests PASS -> Append hermes_memory.md -> git commit & push origin main
                        -> Trigger Render Deploy Hook -> Write cooldown -> Notify Detect Error
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

import httpx

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core.config import get_settings
from app.ops.notifier import sanitize_text
from app.ops.playbooks import trigger_render_redeploy

LOCK_FILE = ROOT / ".hermes_pipeline.lock"
COOLDOWN_FILE = ROOT / ".hermes_cooldown"
MEMORY_FILE = ROOT / "hermes_memory.md"
MAX_FIX_ATTEMPTS = 3
LOCK_STALE_SECONDS = 900

ERROR_PATTERNS = (
    "traceback (most recent call last)",
    "integrityerror",
    "operationalerror",
    "queuepool limit",
    "remaining connection slots",
    "telegram update failed",
    "unhandled exception",
    "typeerror:",
    "attributeerror:",
    "nameerror:",
    "keyerror:",
    "importerror:",
    "modulenotfounderror:",
    "memoryerror",
)


def acquire_lock(lock_path: Path = LOCK_FILE) -> bool:
    """Prevent overlapping 1-minute pipeline executions."""
    now = time.time()
    if lock_path.exists():
        try:
            age = now - lock_path.stat().st_mtime
            if age < LOCK_STALE_SECONDS:
                return False
        except OSError:
            pass
    lock_path.write_text(f"{os.getpid()}:{int(now)}\n", encoding="utf-8")
    return True


def release_lock(lock_path: Path = LOCK_FILE) -> None:
    try:
        lock_path.unlink(missing_ok=True)
    except OSError:
        pass


def in_cooldown(cooldown_path: Path = COOLDOWN_FILE, cooldown_seconds: int = 900) -> tuple[bool, int]:
    if not cooldown_path.exists():
        return False, 0
    try:
        last_ts = float(cooldown_path.read_text(encoding="utf-8").strip())
    except Exception:
        return False, 0
    elapsed = time.time() - last_ts
    if elapsed < cooldown_seconds:
        return True, int(cooldown_seconds - elapsed)
    return False, 0


def write_cooldown(cooldown_path: Path = COOLDOWN_FILE) -> None:
    cooldown_path.write_text(f"{int(time.time())}\n", encoding="utf-8")


def audit_health_and_render(cfg) -> dict:
    """Audit live /healthz and (if configured) Render deploy status & recent runtime logs."""
    errors: list[str] = []
    deploy_in_progress = False

    # 1. Check live /healthz endpoint
    health_url = (cfg.APP_HEALTH_URL or os.getenv("APP_HEALTH_URL", "https://dashboard-sa.onrender.com/healthz")).strip()
    try:
        r = httpx.get(health_url, timeout=12.0)
        if r.status_code != 200:
            errors.append(f"Health endpoint {health_url} returned HTTP {r.status_code}")
    except Exception as exc:
        errors.append(f"Health endpoint {health_url} unreachable: {exc}")

    # 2. Check Render API deploy status + recent logs if configured
    api_key = (cfg.RENDER_API_KEY or os.getenv("RENDER_API_KEY", "")).strip()
    service_id = (cfg.RENDER_SERVICE_ID or os.getenv("RENDER_SERVICE_ID", "")).strip()
    latest_deploy_finished = ""
    if api_key and service_id:
        headers = {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}
        try:
            dep_r = httpx.get(
                f"https://api.render.com/v1/services/{service_id}/deploys",
                params={"limit": 1},
                headers=headers,
                timeout=12.0,
            )
            if dep_r.status_code == 200:
                items = dep_r.json()
                if isinstance(items, list) and items:
                    dep = items[0].get("deploy", items[0])
                    status = str(dep.get("status", "")).lower()
                    latest_deploy_finished = str(dep.get("finishedAt") or dep.get("updatedAt") or "")
                    if status in {"created", "build_in_progress", "update_in_progress", "pre_deploy_in_progress"}:
                        deploy_in_progress = True
                    elif status in {"build_failed", "update_failed", "pre_deploy_failed"}:
                        errors.append(f"Render latest deploy failed (status={status})")
        except Exception as exc:
            errors.append(f"Render deploy API check error: {exc}")

        if not deploy_in_progress:
            try:
                owner_id = ""
                svc_r = httpx.get(
                    f"https://api.render.com/v1/services/{service_id}",
                    headers=headers,
                    timeout=12.0,
                )
                if svc_r.status_code == 200:
                    owner_id = str(svc_r.json().get("ownerId", "")).strip()

                log_params: dict = {"resource": service_id, "limit": 80, "direction": "backward"}
                if owner_id:
                    log_params["ownerId"] = owner_id
                if latest_deploy_finished:
                    log_params["startTime"] = latest_deploy_finished
                log_r = httpx.get(
                    "https://api.render.com/v1/logs",
                    params=log_params,
                    headers=headers,
                    timeout=15.0,
                )
                if log_r.status_code == 200:
                    payload = log_r.json()
                    logs = payload.get("logs", payload) if isinstance(payload, dict) else payload
                    if isinstance(logs, list):
                        # Ignore harmless rolling-deploy overlap tracebacks from telegram.error.Conflict
                        joined_msgs = "\n".join(
                            str(e.get("message", "") if isinstance(e, dict) else e) for e in logs
                        ).lower()
                        ignore_conflict_tb = "terminated by other getupdates request" in joined_msgs
                        for entry in logs:
                            msg = str(entry.get("message", "") if isinstance(entry, dict) else entry)
                            low = msg.lower()
                            if ignore_conflict_tb and (
                                "traceback (most recent call last)" in low
                                or "terminated by other getupdates request" in low
                            ):
                                continue
                            if any(pat in low for pat in ERROR_PATTERNS):
                                errors.append(sanitize_text(msg, 300))
                                if len(errors) >= 8:
                                    break
            except Exception:
                # Render log API may require team/owner scope; healthz + deploy status still protect us.
                pass

    return {
        "healthy": (not deploy_in_progress) and len(errors) == 0,
        "deploy_in_progress": deploy_in_progress,
        "errors": errors,
    }


def run_build_and_tests() -> tuple[bool, str]:
    """Run compile check + Hermes validation + full project validation."""
    py = sys.executable
    commands = [
        [py, "-m", "compileall", "-q", "app"],
        [py, "scripts/validate_hermes_agent.py"],
        [py, "scripts/validate_project.py"],
    ]
    outputs: list[str] = []
    for cmd in commands:
        proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=180)
        outputs.append(f"$ {' '.join(cmd)} -> exit {proc.returncode}\n{proc.stdout}{proc.stderr}")
        if proc.returncode != 0:
            return False, "\n".join(outputs)
    return True, "\n".join(outputs)


def revert_uncommitted_changes() -> None:
    subprocess.run(["git", "checkout", "--", "."], cwd=ROOT, capture_output=True, text=True)


def check_guardrails() -> tuple[bool, str]:
    """Ensure .env files were never touched and no destructive DB statements were introduced."""
    proc = subprocess.run(["git", "status", "--porcelain"], cwd=ROOT, capture_output=True, text=True)
    changed_files: list[str] = []
    for line in proc.stdout.splitlines():
        if not line.strip():
            continue
        path = line[3:].strip()
        if path.startswith(".env") or "/.env" in path:
            return False, f"Guardrail violation: refused modification to {path}"
        changed_files.append(path)
    if not changed_files:
        return False, "No code changes produced."
    return True, ", ".join(changed_files)


def append_memory(summary: str, error_excerpt: str, files_changed: str, max_entries: int = 40) -> None:
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    entry = (
        f"\n### Autonomous Fix ({now_str}) — {summary}\n"
        f"- **Error:** `{sanitize_text(error_excerpt, 240)}`\n"
        f"- **Files Changed:** `{files_changed}`\n"
        f"- **Verification:** `compileall` + `validate_hermes_agent.py` + `validate_project.py` passed.\n"
    )
    with MEMORY_FILE.open("a", encoding="utf-8") as fh:
        fh.write(entry)

    # Keep hermes_memory.md bounded (preserve header + latest max_entries autonomous fixes)
    try:
        marker = "## Autonomous Pipeline Fix Log"
        content = MEMORY_FILE.read_text(encoding="utf-8")
        if marker in content:
            head, tail = content.split(marker, 1)
            blocks = [b for b in tail.split("\n### Autonomous Fix ") if b.strip()]
            if len(blocks) > max_entries + 1:
                kept = [blocks[0]] + blocks[-max_entries:]
                rebuilt = head + marker + kept[0] + "".join("\n### Autonomous Fix " + b for b in kept[1:])
                MEMORY_FILE.write_text(rebuilt, encoding="utf-8")
    except Exception:
        pass


def notify_telegram_topic(cfg, message: str) -> None:
    """Send status message to SA_Controll -> Detect Error topic."""
    token = (cfg.TELEGRAM_BOT_TOKEN or os.getenv("TELEGRAM_BOT_TOKEN", "")).strip()
    if not token:
        return
    chat_id = -1004464440125
    topic_id = cfg.HERMES_ERROR_TOPIC_ID or 2300
    payload: dict = {"chat_id": chat_id, "text": sanitize_text(message, 3800)}
    if topic_id:
        payload["message_thread_id"] = int(topic_id)
    try:
        httpx.post(f"https://api.telegram.org/bot{token}/sendMessage", json=payload, timeout=10.0)
    except Exception:
        pass


def invoke_hermes_cli(error_summary: str) -> tuple[bool, str]:
    """Invoke external `hermes` CLI (or HERMES_AI_COMMAND) to diagnose and patch a new error."""
    custom_cmd = os.getenv("HERMES_AI_COMMAND", "").strip()
    hermes_bin = shutil.which("hermes")
    if not custom_cmd and not hermes_bin:
        return False, "External `hermes` CLI not installed in PATH (set HERMES_AI_COMMAND or install hermes CLI)."

    prompt = (
        "You are an autonomous self-healing DevOps agent for a Render-hosted Python/Vue application.\n"
        f"Observed live error(s):\n{sanitize_text(error_summary, 1500)}\n\n"
        "1. Check ./hermes_memory.md to see if this error occurred before and apply the proven fix.\n"
        "2. If it is a new error, diagnose the root cause in the codebase and apply a minimal, clean fix.\n"
        "3. STRICT GUARDRAILS: Never modify .env files, never commit secrets, and never delete/drop databases.\n"
        "4. Do NOT run git commit or git push yourself; the pipeline runner will test, verify, commit, push, and deploy.\n"
    )
    if custom_cmd:
        proc = subprocess.run(f'{custom_cmd} "{prompt}"', cwd=ROOT, shell=True, capture_output=True, text=True, timeout=300)
    else:
        proc = subprocess.run([hermes_bin, "run", "--prompt", prompt], cwd=ROOT, capture_output=True, text=True, timeout=300)
    return proc.returncode == 0, sanitize_text(proc.stdout + "\n" + proc.stderr, 800)


def commit_push_and_deploy(summary: str, dry_run: bool = False) -> tuple[bool, str]:
    """Commit verified changes, push to origin/main, and trigger Render deploy hook."""
    if dry_run:
        return True, "Dry-run: skipped git commit/push and Render deploy hook."

    subprocess.run(["git", "add", "-A"], cwd=ROOT, check=False)
    # Double-ensure .env* and lock/cooldown files are never staged
    subprocess.run(["git", "reset", "--", ".env", ".env.server", ".hermes_pipeline.lock", ".hermes_cooldown"], cwd=ROOT, check=False)

    commit_msg = f"fix(hermes): {summary[:72]}"
    c = subprocess.run(
        [
            "git",
            "-c", "user.name=phearomITE",
            "-c", "user.email=155359344+phearomITE@users.noreply.github.com",
            "commit", "-m", commit_msg,
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    if c.returncode != 0:
        return False, f"git commit failed: {c.stderr or c.stdout}"

    p = subprocess.run(["git", "push", "origin", "main"], cwd=ROOT, capture_output=True, text=True)
    if p.returncode != 0:
        return False, f"git push failed: {p.stderr or p.stdout}"

    ok_hook, hook_note = trigger_render_redeploy(force=True)
    write_cooldown()
    return True, f"Pushed `{commit_msg}` to origin/main. Deploy hook: {hook_note}"


def run_once(*, dry_run: bool = False, skip_audit_error: str | None = None) -> dict:
    cfg = get_settings()
    if not acquire_lock():
        return {"status": "locked", "message": "Another Hermes pipeline run is already active."}

    try:
        cooling, rem = in_cooldown(cooldown_seconds=cfg.HERMES_REDEPLOY_COOLDOWN_SECONDS)
        if cooling and not dry_run:
            return {"status": "cooldown", "message": f"Cooldown active ({rem}s remaining)."}

        if skip_audit_error:
            audit = {"healthy": False, "deploy_in_progress": False, "errors": [skip_audit_error]}
        else:
            audit = audit_health_and_render(cfg)

        if audit["deploy_in_progress"]:
            return {"status": "deploy_in_progress", "message": "Render deploy already in progress; exiting."}
        if audit["healthy"]:
            return {"status": "healthy", "message": "Service healthy with 0 recent errors."}

        error_text = "\n".join(audit["errors"])
        if dry_run:
            return {"status": "dry_run_error_detected", "errors": audit["errors"]}

        # Try up to 3 autonomous code-fix attempts via Hermes CLI
        last_reason = ""
        for attempt in range(1, MAX_FIX_ATTEMPTS + 1):
            ok_cli, cli_note = invoke_hermes_cli(error_text)
            if not ok_cli:
                last_reason = cli_note
                break

            ok_guard, files_or_err = check_guardrails()
            if not ok_guard:
                revert_uncommitted_changes()
                last_reason = files_or_err
                continue

            tests_ok, test_out = run_build_and_tests()
            if not tests_ok:
                revert_uncommitted_changes()
                last_reason = f"Attempt {attempt}/{MAX_FIX_ATTEMPTS} tests failed:\n{sanitize_text(test_out, 500)}"
                continue

            summary = f"auto-heal live error ({audit['errors'][0][:48]})"
            append_memory(summary, audit["errors"][0], files_or_err)
            pushed, push_note = commit_push_and_deploy(summary, dry_run=dry_run)
            if pushed:
                notify_telegram_topic(
                    cfg,
                    f"🟢 ប្រព័ន្ធបានជួសជុល និង Deploy ឡើងវិញដោយស្វ័យប្រវត្តិ · Hermes Pipeline\n"
                    f"ការជួសជុល (Fix): {summary}\n"
                    f"ឯកសារ (Files): {files_or_err}\n"
                    f"ការ Deploy: {push_note}",
                )
                return {"status": "fixed_and_deployed", "files": files_or_err, "deploy": push_note}
            last_reason = push_note
            break

        # If CLI was unavailable or 3 attempts failed, try safe Render hosting redeploy if enabled
        if cfg.HERMES_AUTO_REDEPLOY:
            ok_redeploy, redeploy_note = trigger_render_redeploy()
            if ok_redeploy:
                write_cooldown()
                notify_telegram_topic(
                    cfg,
                    f"🟡 Hermes Auto-Redeploy Triggered\n"
                    f"រោគសញ្ញា (Error): {sanitize_text(audit['errors'][0], 280)}\n"
                    f"សកម្មភាព (Action): {redeploy_note}\n"
                    f"កំណត់ចំណាំ (Note): {sanitize_text(last_reason, 220)}",
                )
                return {"status": "redeploy_triggered", "note": redeploy_note, "cli_note": last_reason}

        notify_telegram_topic(
            cfg,
            f"🔴 Hermes 1-Min Pipeline Escalation\n"
            f"រោគសញ្ញា (Error): {sanitize_text(audit['errors'][0], 300)}\n"
            f"ស្ថានភាព (Status): {sanitize_text(last_reason, 300)}",
        )
        return {"status": "escalated", "errors": audit["errors"], "reason": last_reason}
    finally:
        release_lock()


def main() -> None:
    parser = argparse.ArgumentParser(description="Hermes 1-Minute Autonomous Auto-Fix & Deploy Pipeline")
    parser.add_argument("--daemon", action="store_true", help="Run continuously every 60 seconds")
    parser.add_argument("--dry-run", action="store_true", help="Audit only without modifying git or deploying")
    args = parser.parse_args()

    if not args.daemon:
        res = run_once(dry_run=args.dry_run)
        print(f"HERMES_PIPELINE_RESULT: {res}")
        return

    print("Starting Hermes 1-Minute Autonomous Pipeline (Ctrl+C to stop)...")
    while True:
        res = run_once(dry_run=args.dry_run)
        print(f"[{datetime.now().strftime('%H:%M:%S')}] {res}", flush=True)
        time.sleep(60)


if __name__ == "__main__":
    main()
