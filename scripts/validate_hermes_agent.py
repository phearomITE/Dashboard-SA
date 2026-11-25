"""Automated validation suite for Hermes AI Ops Agent (self-healing, Second Brain, circuit breaker, Detect Error topic)."""
from __future__ import annotations

import asyncio
from datetime import datetime
from pathlib import Path
import sys
import tempfile

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.database.database import Base
from app.database.models import IncidentMemory, MonitoringPreferences, PinHistory
from app.ops.hermes_agent import HermesOpsAgent
from app.ops.notifier import sanitize_text


class _FakeBot:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_message(self, **kwargs):
        self.sent.append(kwargs)
        return True


async def run_tests() -> None:
    # 1. Secret redaction check (Aiven, Neon, Render API/Hook, Gemini, Telegram token)
    sanitized = sanitize_text(
        "postgres://avnadmin:AVNS_Secret123@host:14996/db "
        "npg_NeonPass999 rnd_RenderKey888 AIzaSyDummyGeminiKey1234567890 "
        "https://api.render.com/deploy/srv-abc?key=HookSecret777 "
        "token 123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg"
    )
    for secret in ("AVNS_Secret123", "npg_NeonPass999", "rnd_RenderKey888", "AIzaSyDummyGeminiKey1234567890", "HookSecret777", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefg"):
        assert secret not in sanitized, (secret, sanitized)

    # 2. Signature normalization check
    sig1 = HermesOpsAgent.normalize_signature("db", "QueuePool timeout at 2026-11-22 10:35:22 pid=101")
    sig2 = HermesOpsAgent.normalize_signature("db", "QueuePool timeout at 2026-11-22 11:40:59 pid=999")
    assert sig1 == sig2, (sig1, sig2)

    # Isolated file-backed SQLite DB so engine.dispose() persists schema like PostgreSQL
    tmpdir = tempfile.TemporaryDirectory()
    eng = create_engine(
        f"sqlite:///{Path(tmpdir.name) / 'hermes_test.db'}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False)

    db = Session()
    db.add(MonitoringPreferences(
        id=1,
        controller_alert_group_id=-1004464440125,
        hermes_enabled=True,
        hermes_auto_heal=True,
        hermes_error_topic_id=412,
    ))
    db.commit()
    db.close()

    bot = _FakeBot()
    agent = HermesOpsAgent(session_factory=Session, target_engine=eng)
    agent.attach_bot(bot)

    # 3. 1st occurrence -> auto-heal + 3/3 verify + learn in Second Brain
    err = TimeoutError("QueuePool limit of size 4 overflow 3 reached, connection timed out")
    res1 = await agent.handle_error("dashboard_api", err, context_info="GET /api/workspace", bot=bot)
    assert res1["status"] == "resolved" and res1["auto_healed"] is True, res1
    assert res1["verified_checks"] == 3 and res1["occurrences"] == 1 and res1["matched_memory"] is False, res1
    assert len(bot.sent) == 2, len(bot.sent)
    assert bot.sent[0]["chat_id"] == -1004464440125 and bot.sent[0]["message_thread_id"] == 412, bot.sent[0]
    assert "🔴" in bot.sent[0]["text"] and "🟢" in bot.sent[1]["text"], bot.sent

    # 4. 2nd occurrence -> matches Second Brain memory + increments count
    res2 = await agent.handle_error("dashboard_api", err, context_info="GET /api/live-map", bot=bot)
    assert res2["status"] == "resolved" and res2["matched_memory"] is True and res2["occurrences"] == 2, res2

    # 5. 3rd occurrence still allowed; 4th occurrence hits circuit breaker -> escalated; 5th deduped (no alert spam)
    res3 = await agent.handle_error("dashboard_api", err, bot=bot)
    assert res3["status"] == "resolved" and res3["occurrences"] == 3, res3
    sent_before_cb = len(bot.sent)
    res4 = await agent.handle_error("dashboard_api", err, bot=bot)
    assert res4["status"] == "escalated" and res4["occurrences"] == 4, res4
    assert len(bot.sent) == sent_before_cb + 1, (len(bot.sent), sent_before_cb)
    res5 = await agent.handle_error("dashboard_api", err, bot=bot)
    assert res5["status"] == "escalated" and res5["occurrences"] == 5, res5
    assert len(bot.sent) == sent_before_cb + 1, "Expected 15-min escalation dedupe to suppress repeat alert"

    # 6. Watchdog auto-detects & repairs blank Province/District/Commune + leg_km=0.0
    db = Session()
    db.add(PinHistory(
        telegram_user_id=90028177,
        group_id=-1001,
        group_name="R3-SA-KSM1(kompong som)",
        name="Test Coastal SA",
        lat=10.606467,
        lon=103.516090,
        map_link="https://maps.google.com/?q=10.606467,103.516090",
        province=None,
        district=None,
        commune=None,
        leg_km=0.0,
        geo_checked=True,
        pinned_at=datetime(2026, 11, 22, 17, 23, 0),
        window_start=datetime(2026, 11, 22, 17, 0, 0),
        window_end=datetime(2026, 11, 22, 17, 30, 0),
    ))
    db.commit()
    db.close()

    wd = await agent.run_watchdog(bot=bot)
    assert wd["issues_found"] == 1 and wd["status"] == "healthy", wd
    db = Session()
    repaired = db.query(PinHistory).first()
    assert repaired.province == "Preah Sihanouk" and repaired.district == "Preah Sihanouk" and repaired.commune == "Buon", (
        repaired.province, repaired.district, repaired.commune
    )
    assert repaired.leg_km == 0.01, repaired.leg_km
    mem_count = db.query(IncidentMemory).count()
    assert mem_count == 2, mem_count
    db.close()

    # 7. Test alert delivery to SA_Controll -> Detect Error topic
    test_res = await agent.send_test_alert(bot=bot)
    assert test_res["ok"] is True and test_res["topic_id"] == 412, test_res

    # 8. UniqueViolation (concurrent group insert) -> auto-healed via db_unique_conflict_recovery
    dup_err = RuntimeError(
        'IntegrityError: (psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint '
        '"ix_telegram_groups_group_id" DETAIL: Key (group_id)=(-1002297502961) already exists.'
    )
    res_dup = await agent.handle_error("telegram_bot", dup_err, context_info="update_id=12345", bot=bot)
    assert res_dup["status"] == "resolved" and res_dup["auto_healed"] is True, res_dup
    assert res_dup["playbook"] == "db_unique_conflict_recovery" and res_dup["verified_checks"] == 3, res_dup

    # 9. Render hosting redeploy classification + 1-min pipeline lock/cooldown check
    from app.ops.playbooks import classify_playbook
    from scripts.hermes_autonomous_pipeline import acquire_lock, in_cooldown, release_lock, write_cooldown

    pb_name, _ = classify_playbook("hosting", "Event loop is closed — worker died")
    assert pb_name == "render_hosting_redeploy", pb_name
    tmp_lock = Path(tmpdir.name) / ".test.lock"
    assert acquire_lock(tmp_lock) is True
    assert acquire_lock(tmp_lock) is False
    release_lock(tmp_lock)
    assert acquire_lock(tmp_lock) is True
    release_lock(tmp_lock)
    tmp_cd = Path(tmpdir.name) / ".test.cd"
    assert in_cooldown(tmp_cd, 60)[0] is False
    write_cooldown(tmp_cd)
    assert in_cooldown(tmp_cd, 60)[0] is True

    # 10. DB storage quota report + safe cleanup playbook + Server Resource monitor + Security Guard IP blocker
    from app.ops.playbooks import (
        get_database_storage_report,
        get_server_resource_report,
        plan_subtasks,
        playbook_db_storage_cleanup,
        playbook_full_system_recovery,
        playbook_server_resource_relief,
    )
    from app.ops.security_guard import HermesSecurityGuard

    storage_rep = get_database_storage_report(Session)
    assert storage_rep["quota_mb"] >= 100 and "tables" in storage_rep, storage_rep
    clean_res = playbook_db_storage_cleanup(Session, retention_days=1)
    assert clean_res.healed is True and clean_res.verified_checks == 3, clean_res

    srv_rep = get_server_resource_report()
    assert "cpu_pct" in srv_rep and "ram_pct" in srv_rep and "disk_pct" in srv_rep and "net_recv_mb" in srv_rep, srv_rep
    relief_res = playbook_server_resource_relief(Session, target_engine=eng)
    assert relief_res.healed is True and relief_res.verified_checks == 3, relief_res

    # 11. Priority 2 (Semantic Memory >= 80% match) & Priority 3 (Multi-Step Sub-Task Planner)
    plan = plan_subtasks("full_system_recovery")
    assert len(plan) >= 4, plan
    full_res = playbook_full_system_recovery(Session, target_engine=eng)
    assert full_res.healed is True and full_res.verified_checks == 3, full_res

    similar_err = RuntimeError(
        'IntegrityError: (psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint '
        '"ix_telegram_groups_group_id" DETAIL: Key (group_id)=(-10099887766) already exists on concurrent insert.'
    )
    res_sem = await agent.handle_error("telegram_bot", similar_err, context_info="update_id=99999", bot=bot)
    assert res_sem["status"] == "resolved" and res_sem["matched_memory"] is True, res_sem

    guard = HermesSecurityGuard()
    newly, _ = guard.inspect_request("198.51.100.25", "/.env", "")
    assert newly is True and guard.is_blocked("198.51.100.25")[0] is True
    assert guard.is_blocked("127.0.0.1")[0] is False
    assert guard.summary()["active_block_count"] == 1

    eng.dispose()
    tmpdir.cleanup()
    print("HERMES_AGENT_VALIDATION_OK: signature, Second Brain learning, 3x verify, circuit breaker, geo/dist watchdog, UniqueViolation recovery, DB storage quota/cleanup, Security Guard, Render redeploy, and 1-min pipeline guards all passed.")


if __name__ == "__main__":
    asyncio.run(run_tests())
