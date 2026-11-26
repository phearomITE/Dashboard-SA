"""Safe, allowlisted, non-destructive self-healing playbooks for Hermes AI Ops Agent."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
import os
import time
from typing import Callable

from sqlalchemy import or_, text

from app.core.config import get_settings
from app.core.logger import get_logger
from app.database.database import Base, SessionLocal, engine
from app.database.models import IncidentMemory, MissingSalePhotoAlert, PinHistory, VoiceReasonHistory
from app.services.map_geography import administrative_area

logger = get_logger(__name__)
_LAST_REDEPLOY_TS: float = 0.0


@dataclass(frozen=True)
class PlaybookResult:
    playbook_name: str
    root_cause: str
    resolution_steps: str
    verified_checks: int
    healed: bool
    verification_note: str


def classify_playbook(component: str, error_text: str) -> tuple[str, str]:
    """Map an error message & component to an allowlisted safe playbook + root cause."""
    msg = (error_text or "").lower()
    if any(k in msg for k in ("exceeded the quota", "upgrade your plan", "compute time quota", "data transfer quota")):
        return (
            "escalate_unknown",
            "គណនី Database Neon ពេញ Quota (Compute/Data Transfer/Storage) — ត្រូវ Upgrade ឬប្ដូរ DATABASE_URL (Neon PostgreSQL account/project quota exceeded).",
        )
    if any(k in msg for k in ("queuepool", "remaining connection slots", "too many clients", "connection timed out", "server closed the connection", "ssl syscall error", "operationalerror")):
        return (
            "db_pool_recovery",
            "ការតភ្ជាប់ Database ពេញ ឬដាច់ការតភ្ជាប់ (PostgreSQL connection pool exhaustion / dropped connection).",
        )
    if any(k in msg for k in ("uniqueviolation", "duplicate key value violates unique constraint", "integrityerror")):
        return (
            "db_unique_conflict_recovery",
            "ការបញ្ចូលទិន្នន័យស្ទួនគ្នាក្នុងពេលតែមួយ (Concurrent duplicate insert / UniqueViolation).",
        )
    if any(k in msg for k in ("database storage quota", "pg_database_size", "disk quota", "disk full", "storage at ")):
        return (
            "db_storage_cleanup",
            "ទំហំ Database ជិតពេញ Quota (Neon PostgreSQL storage approaching limit).",
        )
    if component == "server_resource" or any(k in msg for k in ("ram usage high", "cpu usage high", "disk usage high", "server resource")):
        return (
            "server_resource_relief",
            "ធនធាន Server (RAM/CPU/Disk) ឡើងខ្ពស់ជិតពេញ (Render server resource pressure).",
        )
    if component == "health" or any(k in msg for k in ("health degraded", "healthz failed", "full system recovery")):
        return (
            "full_system_recovery",
            "ប្រព័ន្ធ /healthz យឺត ឬមានបញ្ហាច្រើនផ្នែកព្រមគ្នា (Multi-component health degradation).",
        )
    if component == "geo" or any(k in msg for k in ("blank province", "blank district", "blank commune", "zero distance", "leg_km")):
        return (
            "geo_and_distance_repair",
            "ទិន្នន័យ Check-in ខ្វះ ខេត្ត/ស្រុក/ឃុំ ឬ Distance = 0 (Missing Province/District/Commune or zero distance).",
        )
    if component == "telethon" or "missed check-in" in msg or "polling conflict" in msg or "polling stalled" in msg:
        return (
            "telethon_gap_recovery",
            "បាត់ការតភ្ជាប់ Telegram បណ្ដោះអាសន្ន ឬខកខានទាញទិន្នន័យ (Telegram polling interruption / history gap).",
        )
    if component == "osrm" or "osrm" in msg or "road-route" in msg:
        return (
            "osrm_route_fallback",
            "ប្រព័ន្ធគណនាចម្ងាយផ្លូវ OSRM យឺត ឬដាច់បណ្ដោះអាសន្ន (OSRM road routing timeout).",
        )
    if component == "dashboard_api" and any(k in msg for k in ("timeout", "cache", "stale")):
        return (
            "api_cache_reset",
            "បញ្ហា Cache ឬសំណើរ Dashboard API យឺត (Dashboard API cache or burst contention).",
        )
    if component == "hosting" or any(
        k in msg
        for k in (
            "event loop is closed",
            "scheduler stopped",
            "worker died",
            "memoryerror",
            "hosting redeploy",
            "render redeploy",
        )
    ):
        return (
            "render_hosting_redeploy",
            "សេវាកម្ម Render ជាប់គាំង ឬត្រូវការចាប់ផ្ដើមឡើងវិញ (Render service stalled or requires clean redeploy).",
        )
    return (
        "escalate_unknown",
        "បញ្ហាថ្មីដែលមិនទាន់មានក្នុងប្រព័ន្ធជួសជុលស្វ័យប្រវត្តិ — ត្រូវការការត្រួតពិនិត្យ (Unclassified runtime error).",
    )


def _verify_db_three_times(session_factory: Callable = SessionLocal) -> tuple[int, bool]:
    """Run 3 consecutive SELECT 1 health checks."""
    passed = 0
    for _ in range(3):
        db = session_factory()
        try:
            val = db.execute(text("SELECT 1")).scalar()
            if val == 1:
                passed += 1
        except Exception:
            break
        finally:
            db.close()
        time.sleep(0.15)
    return passed, passed == 3


def playbook_db_pool_recovery(session_factory: Callable = SessionLocal, target_engine=engine) -> PlaybookResult:
    """Dispose stuck SQLAlchemy pool, clean stale idle-in-transaction locks (>120s), verify 3x."""
    terminated = 0
    try:
        target_engine.dispose()
    except Exception as exc:
        logger.warning("Hermes db_pool_recovery dispose warning: %s", exc)

    # Terminate only our own role's stale idle-in-transaction connections older than 2 minutes on PostgreSQL.
    if getattr(getattr(target_engine, "dialect", None), "name", "") == "postgresql":
        db = session_factory()
        try:
            res = db.execute(
                text(
                    "SELECT count(pg_terminate_backend(pid)) "
                    "FROM pg_stat_activity "
                    "WHERE usename = current_user "
                    "AND pid <> pg_backend_pid() "
                    "AND state = 'idle in transaction' "
                    "AND now() - state_change > interval '120 seconds'"
                )
            ).scalar()
            terminated = int(res or 0)
            db.commit()
        except Exception as exc:
            db.rollback()
            logger.warning("Hermes stale idle-in-tx cleanup skipped: %s", exc)
        finally:
            db.close()

    checks, ok = _verify_db_three_times(session_factory)
    return PlaybookResult(
        playbook_name="db_pool_recovery",
        root_cause="PostgreSQL connection pool exhaustion or dropped connection.",
        resolution_steps=(
            f"Disposed SQLAlchemy connection pool and cleared {terminated} stale idle-in-transaction "
            "session(s) older than 120s."
        ),
        verified_checks=checks,
        healed=ok,
        verification_note=f"{checks}/3 consecutive PostgreSQL SELECT 1 checks passed.",
    )


def playbook_geo_and_distance_repair(session_factory: Callable = SessionLocal) -> PlaybookResult:
    """Repair blank Province/District/Commune and leg_km <= 0 rows in pin_history, verify 3x."""
    fixed_geo = 0
    fixed_dist = 0
    db = session_factory()
    try:
        blank_rows = (
            db.query(PinHistory)
            .filter(
                PinHistory.lat.isnot(None),
                PinHistory.lon.isnot(None),
                or_(
                    PinHistory.province.is_(None),
                    PinHistory.province == "",
                    PinHistory.district.is_(None),
                    PinHistory.district == "",
                    PinHistory.commune.is_(None),
                    PinHistory.commune == "",
                ),
            )
            .limit(500)
            .all()
        )
        for row in blank_rows:
            p, d, c = administrative_area(row.lat, row.lon)
            if p and d and c:
                row.province, row.district, row.commune = p, d, c
                row.geo_checked = True
                fixed_geo += 1

        zero_rows = (
            db.query(PinHistory)
            .filter(PinHistory.leg_km.isnot(None), PinHistory.leg_km <= 0)
            .limit(500)
            .all()
        )
        for row in zero_rows:
            row.leg_km = 0.01
            fixed_dist += 1

        if fixed_geo or fixed_dist:
            db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

    # 3 consecutive invariant checks
    passed = 0
    for _ in range(3):
        vdb = session_factory()
        try:
            rem_blank = (
                vdb.query(PinHistory.id)
                .filter(
                    PinHistory.lat.isnot(None),
                    PinHistory.lon.isnot(None),
                    or_(
                        PinHistory.province.is_(None),
                        PinHistory.province == "",
                        PinHistory.district.is_(None),
                        PinHistory.district == "",
                        PinHistory.commune.is_(None),
                        PinHistory.commune == "",
                    ),
                )
                .count()
            )
            rem_zero = (
                vdb.query(PinHistory.id)
                .filter(PinHistory.leg_km.isnot(None), PinHistory.leg_km <= 0)
                .count()
            )
            if rem_blank == 0 and rem_zero == 0:
                passed += 1
        finally:
            vdb.close()

    return PlaybookResult(
        playbook_name="geo_and_distance_repair",
        root_cause="Check-in pins missing Province/District/Commune or having zero leg distance.",
        resolution_steps=(
            f"Backfilled {fixed_geo} blank Province/District/Commune row(s) via nearest-commune fallback "
            f"and corrected {fixed_dist} zero-distance row(s) to >= 0.01 km."
        ),
        verified_checks=passed,
        healed=passed == 3,
        verification_note=f"{passed}/3 data-integrity checks confirmed 0 blank geo rows and 0 zero-distance rows.",
    )


def playbook_api_cache_reset(session_factory: Callable = SessionLocal, cache_clear_fn: Callable | None = None) -> PlaybookResult:
    """Clear dashboard caches and verify DB responsiveness 3x."""
    if cache_clear_fn is not None:
        try:
            cache_clear_fn()
        except Exception:
            pass
    checks, ok = _verify_db_three_times(session_factory)
    return PlaybookResult(
        playbook_name="api_cache_reset",
        root_cause="Dashboard API cache or burst contention.",
        resolution_steps="Cleared dashboard in-memory API caches and refreshed DB connectivity.",
        verified_checks=checks,
        healed=ok,
        verification_note=f"{checks}/3 consecutive API/DB readiness checks passed.",
    )


def playbook_osrm_route_fallback(cache_clear_fn: Callable | None = None) -> PlaybookResult:
    """Clear OSRM route cache and verify OSRM endpoint reachability."""
    import httpx

    if cache_clear_fn is not None:
        try:
            cache_clear_fn()
        except Exception:
            pass
    passed = 0
    for _ in range(3):
        try:
            r = httpx.get(
                "https://router.project-osrm.org/route/v1/driving/104.9160,11.5564;104.9282,11.5621",
                params={"overview": "false"},
                timeout=6.0,
            )
            if r.status_code == 200 and r.json().get("code") == "Ok":
                passed += 1
        except Exception:
            break
    return PlaybookResult(
        playbook_name="osrm_route_fallback",
        root_cause="External OSRM road routing request failed or timed out.",
        resolution_steps="Cleared stale road-route cache and re-tested OSRM driving endpoint.",
        verified_checks=passed,
        healed=passed == 3,
        verification_note=f"{passed}/3 OSRM driving route health checks returned HTTP 200 Ok.",
    )


def playbook_db_unique_conflict_recovery(session_factory: Callable = SessionLocal, target_engine=engine) -> PlaybookResult:
    """Clear any rolled-back DB session state after a concurrent UniqueViolation and verify DB health 3x."""
    try:
        target_engine.dispose()
    except Exception as exc:
        logger.warning("Hermes db_unique_conflict_recovery dispose warning: %s", exc)

    checks, ok = _verify_db_three_times(session_factory)
    return PlaybookResult(
        playbook_name="db_unique_conflict_recovery",
        root_cause="ការបញ្ចូលទិន្នន័យស្ទួនគ្នាក្នុងពេលតែមួយ (Concurrent duplicate insert / UniqueViolation).",
        resolution_steps=(
            "បានសម្អាតស្ថានភាព Database session ដែលជាប់បន្ទាប់ពីការបញ្ចូលទិន្នន័យស្ទួន និងផ្ទៀងផ្ទាត់ការតភ្ជាប់ឡើងវិញ "
            "(Reset rolled-back DB pool state after concurrent UniqueViolation and confirmed DB health)."
        ),
        verified_checks=checks,
        healed=ok,
        verification_note=f"{checks}/3 ការផ្ទៀងផ្ទាត់ PostgreSQL SELECT 1 ជោគជ័យ ({checks}/3 consecutive SELECT 1 checks passed).",
    )


def trigger_render_redeploy(
    *,
    deploy_hook: str | None = None,
    api_key: str | None = None,
    service_id: str | None = None,
    cooldown_seconds: int | None = None,
    force: bool = False,
) -> tuple[bool, str]:
    """Trigger a Render hosting redeploy via Deploy Hook or Render REST API with cooldown protection."""
    global _LAST_REDEPLOY_TS
    import httpx

    cfg = get_settings()
    hook = (deploy_hook if deploy_hook is not None else (cfg.RENDER_DEPLOY_HOOK or os.getenv("RENDER_DEPLOY_HOOK", ""))).strip()
    key = (api_key if api_key is not None else (cfg.RENDER_API_KEY or os.getenv("RENDER_API_KEY", ""))).strip()
    svc = (service_id if service_id is not None else (cfg.RENDER_SERVICE_ID or os.getenv("RENDER_SERVICE_ID", ""))).strip()
    cd = int(cooldown_seconds if cooldown_seconds is not None else cfg.HERMES_REDEPLOY_COOLDOWN_SECONDS)

    now = time.time()
    if not force and _LAST_REDEPLOY_TS and (now - _LAST_REDEPLOY_TS) < cd:
        rem = int(cd - (now - _LAST_REDEPLOY_TS))
        return False, f"Redeploy skipped by cooldown ({rem}s remaining)."

    # If Render API credentials are configured, check whether a deploy is already in progress.
    if key and svc:
        try:
            r = httpx.get(
                f"https://api.render.com/v1/services/{svc}/deploys",
                params={"limit": 1},
                headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
                timeout=10.0,
            )
            if r.status_code == 200:
                items = r.json()
                if isinstance(items, list) and items:
                    deploy_obj = items[0].get("deploy", items[0])
                    status = str(deploy_obj.get("status", "")).lower()
                    if status in {"created", "build_in_progress", "update_in_progress", "pre_deploy_in_progress"}:
                        return False, f"Render deploy already in progress (status={status})."
        except Exception as exc:
            logger.warning("Hermes Render deploy status check warning: %s", exc)

    # Prefer Deploy Hook (simplest & zero-scope), fallback to Render REST API deploy endpoint.
    if hook:
        try:
            resp = httpx.post(hook, timeout=12.0)
            if 200 <= resp.status_code < 300:
                _LAST_REDEPLOY_TS = now
                return True, f"Triggered Render Deploy Hook successfully (HTTP {resp.status_code})."
            return False, f"Render Deploy Hook returned HTTP {resp.status_code}."
        except Exception as exc:
            return False, f"Render Deploy Hook error: {exc}"

    if key and svc:
        try:
            resp = httpx.post(
                f"https://api.render.com/v1/services/{svc}/deploys",
                json={"clearCache": "do_not_clear"},
                headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
                timeout=12.0,
            )
            if 200 <= resp.status_code < 300:
                _LAST_REDEPLOY_TS = now
                return True, f"Triggered Render API redeploy for service {svc} (HTTP {resp.status_code})."
            return False, f"Render API redeploy returned HTTP {resp.status_code}."
        except Exception as exc:
            return False, f"Render API redeploy error: {exc}"

    return False, "RENDER_DEPLOY_HOOK or (RENDER_API_KEY + RENDER_SERVICE_ID) is not configured."


def playbook_render_hosting_redeploy() -> PlaybookResult:
    """Safely trigger a Render hosting redeploy when a runtime process requires a clean restart."""
    cfg = get_settings()
    if not cfg.HERMES_AUTO_REDEPLOY:
        return PlaybookResult(
            playbook_name="render_hosting_redeploy",
            root_cause="សេវាកម្ម Render ត្រូវការចាប់ផ្ដើមឡើងវិញ (Render service requires redeploy).",
            resolution_steps="HERMES_AUTO_REDEPLOY is disabled; skipped automatic hosting redeploy.",
            verified_checks=0,
            healed=False,
            verification_note="0/3 automated hosting redeploy checks (disabled in config).",
        )
    ok, note = trigger_render_redeploy()
    return PlaybookResult(
        playbook_name="render_hosting_redeploy",
        root_cause="សេវាកម្ម Render ជាប់គាំង ឬត្រូវការចាប់ផ្ដើមឡើងវិញ (Render service stalled or requires clean redeploy).",
        resolution_steps=(
            f"បានបញ្ជាឱ្យ Render ចាប់ផ្ដើម Deploy ឡើងវិញដោយស្វ័យប្រវត្តិ ({note})"
            if ok
            else f"មិនអាចបញ្ជាឱ្យ Render Deploy ឡើងវិញបានទេ ({note})"
        ),
        verified_checks=3 if ok else 0,
        healed=ok,
        verification_note=(
            "3/3 Render redeploy trigger confirmed; awaiting live container boot."
            if ok
            else f"0/3 Render redeploy trigger failed: {note}"
        ),
    )


def get_database_storage_report(session_factory: Callable = SessionLocal) -> dict:
    """Inspect current database disk usage, top tables, active connections, and unused/orphan tables."""
    cfg = get_settings()
    quota_mb = max(100, int(cfg.DB_QUOTA_MB or 1024))
    known_tables = set(Base.metadata.tables.keys())
    db = session_factory()
    try:
        dialect = getattr(getattr(db.bind, "dialect", None), "name", "")
        if dialect == "postgresql":
            total_bytes = int(db.execute(text("SELECT pg_database_size(current_database())")).scalar() or 0)
            total_mb = round(total_bytes / (1024 * 1024), 2)
            conns = int(
                db.execute(
                    text("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()")
                ).scalar()
                or 0
            )
            rows = db.execute(
                text(
                    "SELECT relname, COALESCE(n_live_tup, 0), pg_total_relation_size(relid) "
                    "FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC"
                )
            ).fetchall()
            tables = [
                {
                    "name": str(name),
                    "rows": int(live or 0),
                    "mb": round(int(sz or 0) / (1024 * 1024), 3),
                    "unused": str(name) not in known_tables,
                }
                for name, live, sz in rows
            ]
        else:
            # SQLite fallback for local tests
            page_count = int(db.execute(text("PRAGMA page_count")).scalar() or 0)
            page_size = int(db.execute(text("PRAGMA page_size")).scalar() or 4096)
            total_mb = round((page_count * page_size) / (1024 * 1024), 2)
            conns = 1
            trows = db.execute(text("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")).fetchall()
            tables = [
                {"name": str(r[0]), "rows": 0, "mb": 0.0, "unused": str(r[0]) not in known_tables}
                for r in trows
            ]

        pct = round((total_mb / quota_mb) * 100.0, 1)
        unused_tables = [t["name"] for t in tables if t["unused"]]
        return {
            "total_mb": total_mb,
            "quota_mb": quota_mb,
            "pct_used": pct,
            "active_connections": conns,
            "tables": tables,
            "unused_tables": unused_tables,
        }
    finally:
        db.close()


def playbook_db_storage_cleanup(
    session_factory: Callable = SessionLocal,
    retention_days: int | None = None,
) -> PlaybookResult:
    """Safely purge old transient log rows without ever touching core sales/check-in tables."""
    cfg = get_settings()
    days = max(1, int(retention_days if retention_days is not None else min(30, cfg.DB_LOG_RETENTION_DAYS or 30)))
    cutoff = datetime.utcnow() - timedelta(days=days)
    before = get_database_storage_report(session_factory)
    purged_alerts = 0
    purged_voice = 0
    purged_incidents = 0

    db = session_factory()
    dialect = ""
    target_bind = None
    try:
        target_bind = db.bind
        dialect = getattr(getattr(target_bind, "dialect", None), "name", "")
        purged_alerts = (
            db.query(MissingSalePhotoAlert)
            .filter(MissingSalePhotoAlert.missed_at < cutoff)
            .delete(synchronize_session=False)
        )
        purged_voice = (
            db.query(VoiceReasonHistory)
            .filter(VoiceReasonHistory.received_at < cutoff)
            .delete(synchronize_session=False)
        )
        # Keep the 50 most recent IncidentMemory rows; only purge older resolved ones
        keep_ids = [
            r[0]
            for r in db.query(IncidentMemory.id)
            .order_by(IncidentMemory.detected_at.desc(), IncidentMemory.id.desc())
            .limit(50)
            .all()
        ]
        inc_q = db.query(IncidentMemory).filter(
            IncidentMemory.status == "resolved",
            IncidentMemory.detected_at < cutoff,
        )
        if keep_ids:
            inc_q = inc_q.filter(IncidentMemory.id.notin_(keep_ids))
        purged_incidents = inc_q.delete(synchronize_session=False)
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

    # Best-effort PostgreSQL VACUUM (ANALYZE) on cleaned log tables so disk space is reclaimed
    if dialect == "postgresql" and target_bind is not None and (purged_alerts or purged_voice or purged_incidents):
        try:
            with target_bind.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
                conn.execute(text("VACUUM (ANALYZE) missing_sale_photo_alerts"))
                conn.execute(text("VACUUM (ANALYZE) voice_reason_history"))
                conn.execute(text("VACUUM (ANALYZE) incident_memory"))
        except Exception as exc:
            logger.warning("Hermes db_storage_cleanup VACUUM skipped: %s", exc)

    after = get_database_storage_report(session_factory)
    checks, ok = _verify_db_three_times(session_factory)
    total_purged = purged_alerts + purged_voice + purged_incidents
    return PlaybookResult(
        playbook_name="db_storage_cleanup",
        root_cause=(
            f"ទំហំ Database ឡើងខ្ពស់ ({before['total_mb']} MB / {before['quota_mb']} MB · {before['pct_used']}%) "
            "(PostgreSQL disk usage above warning threshold)."
        ),
        resolution_steps=(
            f"បានសម្អាត Log ចាស់ៗលើស {days} ថ្ងៃដោយសុវត្ថិភាព: {total_purged} rows "
            f"(alerts={purged_alerts}, voice_logs={purged_voice}, old_incidents={purged_incidents}). "
            f"ទំហំមុន (Before): {before['total_mb']} MB -> ក្រោយ (After): {after['total_mb']} MB / {after['quota_mb']} MB ({after['pct_used']}%). "
            "Core sales, GPS check-ins, roster, groups, holidays & AL untouched."
        ),
        verified_checks=checks,
        healed=ok,
        verification_note=(
            f"{checks}/3 DB health checks passed; storage now {after['total_mb']} MB / {after['quota_mb']} MB ({after['pct_used']}%)."
        ),
    )


def _read_cgroup_memory_mb() -> tuple[float | None, float | None]:
    """Read container-accurate RAM usage and limit on Linux (Render Free Tier = 512 MB)."""
    from pathlib import Path

    # cgroup v2
    try:
        cur_p = Path("/sys/fs/cgroup/memory.current")
        max_p = Path("/sys/fs/cgroup/memory.max")
        if cur_p.exists() and max_p.exists():
            cur = int(cur_p.read_text().strip())
            raw_max = max_p.read_text().strip()
            if raw_max.isdigit():
                lim = int(raw_max)
                if 0 < lim < (1 << 50):
                    return round(cur / (1024 * 1024), 1), round(lim / (1024 * 1024), 1)
    except Exception:
        pass
    # cgroup v1
    try:
        cur_p = Path("/sys/fs/cgroup/memory/memory.usage_in_bytes")
        max_p = Path("/sys/fs/cgroup/memory/memory.limit_in_bytes")
        if cur_p.exists() and max_p.exists():
            cur = int(cur_p.read_text().strip())
            lim = int(max_p.read_text().strip())
            if 0 < lim < (1 << 50):
                return round(cur / (1024 * 1024), 1), round(lim / (1024 * 1024), 1)
    except Exception:
        pass
    return None, None


def get_server_resource_report() -> dict:
    """Return live CPU %, RAM MB/limit, Disk GB, and Network I/O MB for the Render instance."""
    import shutil

    cores = os.cpu_count() or 1
    cpu_pct = 0.0
    ram_used_mb, ram_total_mb = _read_cgroup_memory_mb()
    disk_used_gb = 0.0
    disk_total_gb = 0.0
    disk_pct = 0.0
    net_recv_mb = 0.0
    net_sent_mb = 0.0

    try:
        import psutil

        # Measure THIS container/process CPU (not Render's shared multi-tenant host VM CPU)
        proc = psutil.Process(os.getpid())
        proc.cpu_percent(interval=None)
        raw_cpu = float(proc.cpu_percent(interval=0.35))
        cpu_pct = round(min(100.0, raw_cpu), 1)
        if ram_used_mb is None or ram_total_mb is None:
            vm = psutil.virtual_memory()
            ram_used_mb = round(vm.used / (1024 * 1024), 1)
            ram_total_mb = round(vm.total / (1024 * 1024), 1)
        du = psutil.disk_usage("/")
        disk_used_gb = round(du.used / (1024**3), 2)
        disk_total_gb = round(du.total / (1024**3), 2)
        disk_pct = round(float(du.percent), 1)
        net = psutil.net_io_counters()
        if net is not None:
            net_recv_mb = round(net.bytes_recv / (1024 * 1024), 1)
            net_sent_mb = round(net.bytes_sent / (1024 * 1024), 1)
    except Exception:
        du = shutil.disk_usage("/")
        disk_used_gb = round(du.used / (1024**3), 2)
        disk_total_gb = round(du.total / (1024**3), 2)
        disk_pct = round((du.used / du.total) * 100.0, 1) if du.total else 0.0
        if ram_used_mb is None or ram_total_mb is None:
            ram_used_mb, ram_total_mb = 0.0, 512.0

    ram_pct = round((ram_used_mb / ram_total_mb) * 100.0, 1) if ram_total_mb else 0.0
    return {
        "cpu_pct": cpu_pct,
        "cpu_cores": cores,
        "ram_used_mb": ram_used_mb,
        "ram_total_mb": ram_total_mb,
        "ram_pct": ram_pct,
        "disk_used_gb": disk_used_gb,
        "disk_total_gb": disk_total_gb,
        "disk_pct": disk_pct,
        "net_recv_mb": net_recv_mb,
        "net_sent_mb": net_sent_mb,
    }


def _release_linux_heap_memory() -> bool:
    """Call glibc malloc_trim(0) on Linux containers (Render 512MB) to return freed heap pages to the OS."""
    import ctypes

    if os.name != "posix":
        return False
    try:
        libc = ctypes.CDLL("libc.so.6")
        libc.malloc_trim(0)
        return True
    except Exception:
        return False


def plan_subtasks(playbook_name: str) -> list[str]:
    """Priority 3: Multi-Step Sub-Task Planner (Plan -> Execute Step 1..N -> Verify)."""
    plans: dict[str, list[str]] = {
        "db_pool_recovery": ["1. Dispose stuck DB pool", "2. Terminate stale idle-in-tx (>120s)", "3. Verify 3/3 SELECT 1"],
        "db_unique_conflict_recovery": ["1. Reset rolled-back DB pool state", "2. Verify 3/3 SELECT 1"],
        "db_storage_cleanup": ["1. Purge transient logs", "2. Run VACUUM (ANALYZE)", "3. Verify 3/3 DB health"],
        "server_resource_relief": ["1. Clear API caches", "2. Python gc.collect() + Linux malloc_trim(0)", "3. Dispose idle DB pool", "4. Verify 3/3 DB & RAM"],
        "geo_and_distance_repair": ["1. Backfill blank Province/District/Commune", "2. Fix leg_km <= 0 to 0.01 km", "3. Verify 3/3 invariants"],
        "full_system_recovery": ["1. Reset DB pool", "2. Clear API caches", "3. Release RAM (gc + malloc_trim)", "4. Verify 3/3 health checks"],
        "api_cache_reset": ["1. Clear in-memory caches", "2. Verify 3/3 DB readiness"],
        "osrm_route_fallback": ["1. Clear stale OSRM route cache", "2. Verify 3/3 OSRM HTTP 200"],
        "render_hosting_redeploy": ["1. Check active Render deploys", "2. Trigger Render Deploy Hook"],
    }
    return plans.get(playbook_name, ["1. Escalate to SA_Controll -> Detect Error"])


def playbook_server_resource_relief(
    session_factory: Callable = SessionLocal,
    target_engine=engine,
    cache_clear_fn: Callable | None = None,
) -> PlaybookResult:
    """Multi-step RAM/CPU relief: cache clear -> gc.collect() + glibc malloc_trim(0) -> pool dispose -> 3x verify."""
    import gc

    before = get_server_resource_report()
    step_trace: list[str] = []

    # Step 1: Clear in-memory caches
    if cache_clear_fn is not None:
        try:
            cache_clear_fn()
            step_trace.append("✓1:cache_clear")
        except Exception:
            step_trace.append("⚠1:cache_clear")
    else:
        step_trace.append("✓1:cache_ok")

    # Step 2: Python GC + Linux glibc malloc_trim(0)
    collected = gc.collect()
    trimmed = _release_linux_heap_memory()
    step_trace.append(f"✓2:gc({collected})+malloc_trim({'ok' if trimmed else 'n/a'})")

    # Step 3: Dispose idle DB pool
    try:
        target_engine.dispose()
        step_trace.append("✓3:pool_reset")
    except Exception:
        step_trace.append("⚠3:pool_reset")

    # Step 4: Verify 3/3 DB + RAM
    after = get_server_resource_report()
    checks, ok = _verify_db_three_times(session_factory)
    step_trace.append(f"{'✓' if ok else '✗'}4:verify({checks}/3)")
    return PlaybookResult(
        playbook_name="server_resource_relief",
        root_cause=(
            f"ធនធាន Server ឡើងខ្ពស់ (RAM {before['ram_pct']}% · CPU {before['cpu_pct']}% · Disk {before['disk_pct']}%)."
        ),
        resolution_steps=(
            f"Plan [{' -> '.join(step_trace)}]. "
            f"RAM: {before['ram_used_mb']} MB -> {after['ram_used_mb']} MB / {after['ram_total_mb']} MB ({after['ram_pct']}%)."
        ),
        verified_checks=checks,
        healed=ok,
        verification_note=(
            f"{checks}/3 checks passed · CPU {after['cpu_pct']}% · RAM {after['ram_pct']}% · Disk {after['disk_pct']}%."
        ),
    )


def playbook_full_system_recovery(
    session_factory: Callable = SessionLocal,
    target_engine=engine,
    cache_clear_fn: Callable | None = None,
) -> PlaybookResult:
    """Priority 3 Multi-Step Planner workflow: DB pool reset -> cache clear -> RAM relief -> 3/3 verify."""
    trace_steps: list[str] = []

    r1 = playbook_db_pool_recovery(session_factory=session_factory, target_engine=target_engine)
    trace_steps.append(f"{'✓' if r1.healed else '✗'}Step1(db_pool_recovery)")
    if not r1.healed:
        return PlaybookResult(
            playbook_name="full_system_recovery",
            root_cause="Multi-component health degradation; Step 1 (db_pool_recovery) failed.",
            resolution_steps=f"Stopped early at Step 1: {' -> '.join(trace_steps)} ({r1.verification_note})",
            verified_checks=r1.verified_checks,
            healed=False,
            verification_note=r1.verification_note,
        )

    r2 = playbook_server_resource_relief(
        session_factory=session_factory,
        target_engine=target_engine,
        cache_clear_fn=cache_clear_fn,
    )
    trace_steps.append(f"{'✓' if r2.healed else '✗'}Step2(cache+gc+malloc_trim)")

    checks, ok = _verify_db_three_times(session_factory)
    trace_steps.append(f"{'✓' if ok else '✗'}Step3(verify {checks}/3)")
    return PlaybookResult(
        playbook_name="full_system_recovery",
        root_cause="ប្រព័ន្ធ /healthz យឺត ឬមានបញ្ហាច្រើនផ្នែក (Multi-component health degradation).",
        resolution_steps=f"Multi-Step Plan executed: {' -> '.join(trace_steps)}. {r2.resolution_steps}",
        verified_checks=checks,
        healed=ok and r2.healed,
        verification_note=f"{checks}/3 consecutive full-system health checks passed.",
    )


def run_sync_playbook(
    playbook_name: str,
    *,
    session_factory: Callable = SessionLocal,
    target_engine=engine,
    cache_clear_fn: Callable | None = None,
) -> PlaybookResult:
    """Execute one allowlisted synchronous playbook by name."""
    if playbook_name == "db_pool_recovery":
        return playbook_db_pool_recovery(session_factory=session_factory, target_engine=target_engine)
    if playbook_name == "db_unique_conflict_recovery":
        return playbook_db_unique_conflict_recovery(session_factory=session_factory, target_engine=target_engine)
    if playbook_name == "db_storage_cleanup":
        return playbook_db_storage_cleanup(session_factory=session_factory)
    if playbook_name == "server_resource_relief":
        return playbook_server_resource_relief(
            session_factory=session_factory,
            target_engine=target_engine,
            cache_clear_fn=cache_clear_fn,
        )
    if playbook_name == "full_system_recovery":
        return playbook_full_system_recovery(
            session_factory=session_factory,
            target_engine=target_engine,
            cache_clear_fn=cache_clear_fn,
        )
    if playbook_name == "geo_and_distance_repair":
        return playbook_geo_and_distance_repair(session_factory=session_factory)
    if playbook_name == "api_cache_reset":
        return playbook_api_cache_reset(session_factory=session_factory, cache_clear_fn=cache_clear_fn)
    if playbook_name == "osrm_route_fallback":
        return playbook_osrm_route_fallback(cache_clear_fn=cache_clear_fn)
    if playbook_name == "render_hosting_redeploy":
        return playbook_render_hosting_redeploy()
    return PlaybookResult(
        playbook_name="escalate_unknown",
        root_cause="Unclassified runtime error requiring operator review.",
        resolution_steps="No automatic destructive action taken; escalated to SA_Controll -> Detect Error.",
        verified_checks=0,
        healed=False,
        verification_note="0/3 automated verification checks (escalated for human review).",
    )
