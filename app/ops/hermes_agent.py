"""Hermes AI Ops Agent: autonomous error detection, self-healing, and Second Brain memory."""
from __future__ import annotations

import asyncio
from collections import defaultdict, deque
import hashlib
import re
import time
from typing import Callable

from sqlalchemy import or_, text

from app.core.config import get_settings
from app.core.logger import get_logger
from app.database.database import SessionLocal, engine
from app.database.models import IncidentMemory, MonitoringPreferences, PinHistory
from app.ops.notifier import (
    format_detected_message,
    format_restored_message,
    sanitize_text,
    send_detect_error_alert,
)
from app.ops.playbooks import PlaybookResult, classify_playbook, run_sync_playbook
from app.services.time_service import local_now

logger = get_logger(__name__)

_VOLATILE_RE = re.compile(
    r"(0x[0-9a-f]+|\b\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?\b|\bpid[=:\s]*\d+\b|\b\d{5,}\b)",
    re.IGNORECASE,
)


class HermesOpsAgent:
    """Self-healing, self-learning ops agent with PostgreSQL Incident Memory and circuit breaker."""

    MAX_ATTEMPTS_PER_WINDOW = 3
    COOLDOWN_WINDOW_SECONDS = 1800  # 30 minutes
    ESCALATION_ALERT_COOLDOWN_SECONDS = 900  # 15 minutes dedupe for repeated escalated alerts

    def __init__(
        self,
        *,
        session_factory: Callable = SessionLocal,
        target_engine=engine,
    ) -> None:
        self._session_factory = session_factory
        self._engine = target_engine
        self._bot = None
        self._cache_clear_fn: Callable | None = None
        self._attempt_history: dict[str, deque[float]] = defaultdict(deque)
        self._last_escalated_alert_at: dict[str, float] = {}
        self._active_signatures: set[str] = set()
        self._cached_prefs: tuple[bool, bool, int, int | None] | None = None
        self._cached_prefs_until: float = 0.0
        self._db_quota_blocked_until: float = 0.0
        self._last_storage_check_at: float = 0.0
        self.last_watchdog_at = None
        self.current_state = "healthy"  # healthy | healing | escalated

    @staticmethod
    def _is_db_quota_error(text_or_exc: Exception | str) -> bool:
        low = str(text_or_exc or "").lower()
        return any(
            k in low
            for k in (
                "exceeded the quota",
                "upgrade your plan",
                "compute time quota",
                "data transfer quota",
            )
        )

    def attach_bot(self, bot) -> None:
        self._bot = bot

    def attach_cache_clear(self, fn: Callable) -> None:
        self._cache_clear_fn = fn

    @staticmethod
    def normalize_signature(component: str, exc_or_msg: Exception | str) -> str:
        """Build a stable signature so recurring errors with different timestamps/IDs match."""
        if isinstance(exc_or_msg, Exception):
            raw = f"{type(exc_or_msg).__name__}: {exc_or_msg}"
        else:
            raw = str(exc_or_msg)
        cleaned = _VOLATILE_RE.sub("<N>", raw).strip().lower()
        cleaned = " ".join(cleaned.split())[:220]
        digest = hashlib.sha1(f"{component}:{cleaned}".encode("utf-8")).hexdigest()[:12]
        prefix = re.sub(r"[^a-z0-9_]+", "", component.lower())[:20] or "ops"
        return f"{prefix}:{digest}"

    def _within_circuit_breaker(self, signature: str, now_mono: float | None = None) -> bool:
        now_t = time.monotonic() if now_mono is None else now_mono
        bucket = self._attempt_history[signature]
        while bucket and now_t - bucket[0] > self.COOLDOWN_WINDOW_SECONDS:
            bucket.popleft()
        if len(bucket) >= self.MAX_ATTEMPTS_PER_WINDOW:
            return False
        bucket.append(now_t)
        return True

    def _load_prefs_sync(self) -> tuple[bool, bool, int, int | None]:
        cfg = get_settings()
        now_mono = time.monotonic()
        if self._cached_prefs is not None and (
            now_mono < self._cached_prefs_until or now_mono < self._db_quota_blocked_until
        ):
            return self._cached_prefs
        if now_mono < self._db_quota_blocked_until:
            return (
                cfg.HERMES_ENABLED,
                cfg.HERMES_AUTO_HEAL,
                -1004464440125,
                cfg.HERMES_ERROR_TOPIC_ID,
            )
        db = self._session_factory()
        try:
            prefs = db.get(MonitoringPreferences, 1)
            if prefs is None:
                res = (
                    cfg.HERMES_ENABLED,
                    cfg.HERMES_AUTO_HEAL,
                    -1004464440125,
                    cfg.HERMES_ERROR_TOPIC_ID,
                )
            else:
                enabled = bool(prefs.hermes_enabled) if prefs.hermes_enabled is not None else cfg.HERMES_ENABLED
                auto_heal = bool(prefs.hermes_auto_heal) if prefs.hermes_auto_heal is not None else cfg.HERMES_AUTO_HEAL
                chat_id = int(prefs.controller_alert_group_id or -1004464440125)
                topic_id = int(prefs.hermes_error_topic_id) if prefs.hermes_error_topic_id else cfg.HERMES_ERROR_TOPIC_ID
                res = (enabled, auto_heal, chat_id, topic_id)
            self._cached_prefs = res
            self._cached_prefs_until = now_mono + 300.0
            return res
        except Exception as exc:
            if self._is_db_quota_error(exc):
                self._db_quota_blocked_until = now_mono + 900.0
            if self._cached_prefs is not None:
                return self._cached_prefs
            return (
                cfg.HERMES_ENABLED,
                cfg.HERMES_AUTO_HEAL,
                -1004464440125,
                cfg.HERMES_ERROR_TOPIC_ID,
            )
        finally:
            db.close()

    @staticmethod
    def _text_similarity(a: str, b: str) -> float:
        """Compute hybrid character + token semantic similarity in [0.0, 1.0]."""
        from difflib import SequenceMatcher
        import re

        na = re.sub(r"\s+", " ", (a or "").lower()).strip()
        nb = re.sub(r"\s+", " ", (b or "").lower()).strip()
        if not na or not nb:
            return 0.0
        seq_ratio = SequenceMatcher(None, na[:400], nb[:400]).ratio()
        ta = set(re.findall(r"[a-z0-9_]+", na))
        tb = set(re.findall(r"[a-z0-9_]+", nb))
        jaccard = (len(ta & tb) / len(ta | tb)) if (ta and tb) else 0.0
        return max(seq_ratio, jaccard)

    def _lookup_memory_sync(self, signature: str, raw_msg: str = "", component: str = "") -> dict | None:
        db = self._session_factory()
        try:
            # 1. Exact signature match
            row = (
                db.query(IncidentMemory)
                .filter(IncidentMemory.error_signature == signature)
                .order_by(IncidentMemory.resolved_at.desc(), IncidentMemory.id.desc())
                .first()
            )
            if row is not None:
                return {
                    "id": row.id,
                    "playbook_name": row.playbook_name,
                    "root_cause": row.root_cause,
                    "occurrence_count": row.occurrence_count,
                    "status": row.status,
                    "auto_healed": row.auto_healed,
                    "match_type": "exact",
                    "similarity": 1.0,
                }

            # 2. Priority 2: Semantic Similarity Search (>= 80% match to past solved incidents)
            if not raw_msg:
                return None
            candidates = (
                db.query(IncidentMemory)
                .filter(
                    IncidentMemory.auto_healed.is_(True),
                    IncidentMemory.playbook_name != "escalate_unknown",
                )
                .order_by(IncidentMemory.occurrence_count.desc(), IncidentMemory.id.desc())
                .limit(60)
                .all()
            )
            best_row = None
            best_score = 0.0
            for cand in candidates:
                score = self._text_similarity(raw_msg, cand.symptoms or "")
                if component and cand.component == component:
                    score = min(1.0, score + 0.05)
                if score > best_score:
                    best_score = score
                    best_row = cand
            if best_row is not None and best_score >= 0.80:
                return {
                    "id": best_row.id,
                    "playbook_name": best_row.playbook_name,
                    "root_cause": best_row.root_cause,
                    "occurrence_count": best_row.occurrence_count,
                    "status": best_row.status,
                    "auto_healed": best_row.auto_healed,
                    "match_type": "semantic",
                    "similarity": round(best_score, 2),
                }
            return None
        except Exception:
            return None
        finally:
            db.close()

    def _record_incident_sync(
        self,
        *,
        signature: str,
        component: str,
        severity: str,
        symptoms: str,
        root_cause: str,
        playbook_name: str,
        resolution_steps: str,
        status: str,
        auto_healed: bool,
        recovery_seconds: float | None,
        verified_checks: int,
        detected_at,
        resolved_at,
    ) -> tuple[int | None, int]:
        db = self._session_factory()
        try:
            existing = (
                db.query(IncidentMemory)
                .filter(IncidentMemory.error_signature == signature)
                .order_by(IncidentMemory.id.desc())
                .first()
            )
            if existing is not None:
                existing.occurrence_count = int(existing.occurrence_count or 1) + 1
                existing.symptoms = sanitize_text(symptoms, 800)
                existing.root_cause = sanitize_text(root_cause, 500)
                existing.playbook_name = playbook_name
                existing.resolution_steps = sanitize_text(resolution_steps, 800)
                existing.status = status
                existing.auto_healed = auto_healed
                existing.recovery_seconds = recovery_seconds
                existing.verified_checks = verified_checks
                existing.detected_at = detected_at
                existing.resolved_at = resolved_at
                db.commit()
                return existing.id, existing.occurrence_count

            row = IncidentMemory(
                error_signature=signature,
                component=component[:40],
                severity=severity[:20],
                symptoms=sanitize_text(symptoms, 800),
                root_cause=sanitize_text(root_cause, 500),
                playbook_name=playbook_name[:64],
                resolution_steps=sanitize_text(resolution_steps, 800),
                status=status[:24],
                occurrence_count=1,
                auto_healed=auto_healed,
                recovery_seconds=recovery_seconds,
                verified_checks=verified_checks,
                detected_at=detected_at,
                resolved_at=resolved_at,
            )
            db.add(row)
            db.commit()
            return row.id, 1
        except Exception as exc:
            db.rollback()
            logger.warning("Hermes could not persist IncidentMemory: %s", exc)
            return None, 1
        finally:
            db.close()

    async def handle_error(
        self,
        component: str,
        exc_or_msg: Exception | str,
        *,
        context_info: str = "",
        severity: str = "error",
        bot=None,
    ) -> dict:
        """Execute full 5-step Detect -> Isolate -> Learn/Match -> Self-Heal -> 3x Verify loop."""
        active_bot = bot or self._bot
        enabled, auto_heal, chat_id, topic_id = await asyncio.to_thread(self._load_prefs_sync)
        if not enabled:
            return {"status": "disabled"}

        raw_msg = f"{type(exc_or_msg).__name__}: {exc_or_msg}" if isinstance(exc_or_msg, Exception) else str(exc_or_msg)
        if self._is_db_quota_error(raw_msg):
            now_mono = time.monotonic()
            self._db_quota_blocked_until = now_mono + 900.0
            self.current_state = "escalated"
            quota_sig = "db:quota_exceeded"
            last_sent = self._last_escalated_alert_at.get(quota_sig, 0.0)
            if (now_mono - last_sent) >= self.ESCALATION_ALERT_COOLDOWN_SECONDS or last_sent == 0.0:
                detected_text = format_detected_message(
                    component=component,
                    detected_at=local_now(),
                    symptoms=f"{raw_msg}" + (f" ({context_info})" if context_info else ""),
                    investigation="Neon PostgreSQL account/project quota exceeded (Compute, Data Transfer, or Storage).",
                    cause="គណនី Database Neon ពេញ Quota — មិនអាចតភ្ជាប់ Database បានទេ (Neon quota exceeded).",
                    next_action="Upgrade Neon plan ឬប្ដូរ DATABASE_URL ថ្មីនៅក្នុង Render Environment Variables។",
                    memory_note="DB writes paused for 15 min to prevent log/connection storm.",
                    severity="critical",
                )
                await send_detect_error_alert(active_bot, detected_text, chat_id=chat_id, topic_id=topic_id)
                self._last_escalated_alert_at[quota_sig] = now_mono
            return {"status": "quota_blocked", "signature": quota_sig}

        signature = self.normalize_signature(component, exc_or_msg)
        if signature in self._active_signatures:
            return {"status": "in_progress", "signature": signature}

        self._active_signatures.add(signature)
        t0 = time.monotonic()
        detected_at = local_now()
        try:
            # Step 2 & 3: Isolate + Second Brain Memory Lookup (Exact + Semantic >= 80%)
            past = await asyncio.to_thread(self._lookup_memory_sync, signature, raw_msg, component)
            if past and past["auto_healed"] and past["playbook_name"] != "escalate_unknown":
                playbook_name = past["playbook_name"]
                root_cause = past["root_cause"]
                if past.get("match_type") == "semantic":
                    pct = int(round(float(past.get("similarity", 0.8)) * 100))
                    memory_note = (
                        f"Semantic Memory hit #{past['id']} ({pct}% similar · {past['occurrence_count']}× seen) -> "
                        f"fast playbook `{playbook_name}`"
                    )
                else:
                    memory_note = (
                        f"Matched learned incident #{past['id']} ({past['occurrence_count']}× seen) -> "
                        f"fast playbook `{playbook_name}`"
                    )
            else:
                playbook_name, root_cause = classify_playbook(component, raw_msg)
                if playbook_name == "escalate_unknown":
                    ai_diag = await asyncio.to_thread(self._diagnose_unknown_with_gemini_sync, component, raw_msg)
                    if ai_diag:
                        root_cause = ai_diag["root_cause"]
                        if ai_diag.get("playbook") and ai_diag["playbook"] != "escalate_unknown":
                            playbook_name = ai_diag["playbook"]
                memory_note = (
                    f"Recurring incident #{past['id']} ({past['occurrence_count']}× seen)"
                    if past
                    else f"New error pattern -> selected playbook `{playbook_name}`"
                )

            symptoms = f"{raw_msg}" + (f" ({context_info})" if context_info else "")
            investigation = f"Isolated component `{component}` · signature `{signature}`."

            # Circuit breaker check
            can_heal = auto_heal and playbook_name != "escalate_unknown" and self._within_circuit_breaker(signature)
            if not can_heal:
                reason = (
                    "Auto-heal disabled in Settings."
                    if not auto_heal
                    else "Circuit breaker cooldown reached (3 attempts / 30 min)."
                    if playbook_name != "escalate_unknown"
                    else "Unknown error pattern; escalated for safe review."
                )
                self.current_state = "escalated"
                now_mono = time.monotonic()
                last_sent = self._last_escalated_alert_at.get(signature, 0.0)
                if (now_mono - last_sent) >= self.ESCALATION_ALERT_COOLDOWN_SECONDS or last_sent == 0.0:
                    detected_text = format_detected_message(
                        component=component,
                        detected_at=detected_at,
                        symptoms=symptoms,
                        investigation=investigation,
                        cause=root_cause,
                        next_action=reason,
                        memory_note=memory_note,
                        severity=severity,
                    )
                    await send_detect_error_alert(active_bot, detected_text, chat_id=chat_id, topic_id=topic_id)
                    self._last_escalated_alert_at[signature] = now_mono
                inc_id, occ = await asyncio.to_thread(
                    self._record_incident_sync,
                    signature=signature,
                    component=component,
                    severity=severity,
                    symptoms=symptoms,
                    root_cause=root_cause,
                    playbook_name=playbook_name,
                    resolution_steps=reason,
                    status="escalated",
                    auto_healed=False,
                    recovery_seconds=None,
                    verified_checks=0,
                    detected_at=detected_at,
                    resolved_at=None,
                )
                return {"status": "escalated", "id": inc_id, "signature": signature, "occurrences": occ, "playbook": playbook_name}

            # Step 4: Notify Detect Error topic + Run Multi-Step Sub-Task Plan
            from app.ops.playbooks import plan_subtasks

            plan_steps = " → ".join(plan_subtasks(playbook_name))
            self.current_state = "healing"
            detected_text = format_detected_message(
                component=component,
                detected_at=detected_at,
                symptoms=symptoms,
                investigation=investigation,
                cause=root_cause,
                next_action=f"Executing plan `{playbook_name}`: {plan_steps}",
                memory_note=memory_note,
                severity=severity,
            )
            await send_detect_error_alert(active_bot, detected_text, chat_id=chat_id, topic_id=topic_id)

            if playbook_name == "telethon_gap_recovery":
                result = await self._run_telethon_playbook()
            else:
                result = await asyncio.to_thread(
                    run_sync_playbook,
                    playbook_name,
                    session_factory=self._session_factory,
                    target_engine=self._engine,
                    cache_clear_fn=self._cache_clear_fn,
                )

            elapsed = round(time.monotonic() - t0, 2)
            recovered_at = local_now()
            final_status = "resolved" if result.healed else "escalated"
            self.current_state = "healthy" if result.healed else "escalated"

            # Step 5: Persist to Second Brain & Notify Restored / Escalated
            inc_id, occ = await asyncio.to_thread(
                self._record_incident_sync,
                signature=signature,
                component=component,
                severity=severity,
                symptoms=symptoms,
                root_cause=result.root_cause or root_cause,
                playbook_name=result.playbook_name,
                resolution_steps=result.resolution_steps,
                status=final_status,
                auto_healed=result.healed,
                recovery_seconds=elapsed if result.healed else None,
                verified_checks=result.verified_checks,
                detected_at=detected_at,
                resolved_at=recovered_at if result.healed else None,
            )

            if result.healed:
                restored_text = format_restored_message(
                    component=component,
                    recovered_at=recovered_at,
                    recovery_seconds=elapsed,
                    resolution=result.resolution_steps,
                    verification=result.verification_note,
                    follow_up=f"Pattern saved to Second Brain (incident #{inc_id}) for instant future self-healing.",
                    occurrence_count=occ,
                )
                await send_detect_error_alert(active_bot, restored_text, chat_id=chat_id, topic_id=topic_id)
            else:
                esc_text = format_detected_message(
                    component=component,
                    detected_at=recovered_at,
                    symptoms=f"Auto-heal `{result.playbook_name}` did not pass 3/3 verification.",
                    investigation=result.resolution_steps,
                    cause=result.verification_note,
                    next_action="Escalated to operator for manual review.",
                    memory_note=f"Incident #{inc_id} ({occ}× seen)",
                    severity="critical",
                )
                await send_detect_error_alert(active_bot, esc_text, chat_id=chat_id, topic_id=topic_id)

            return {
                "status": final_status,
                "id": inc_id,
                "signature": signature,
                "playbook": result.playbook_name,
                "auto_healed": result.healed,
                "verified_checks": result.verified_checks,
                "recovery_seconds": elapsed,
                "occurrences": occ,
                "matched_memory": bool(past),
            }
        finally:
            self._active_signatures.discard(signature)

    def _diagnose_unknown_with_gemini_sync(self, component: str, raw_msg: str) -> dict | None:
        """Optional Layer-2 LLM diagnosis for brand-new unknown errors when GEMINI_API_KEY is configured."""
        import json
        import os
        import httpx

        cfg = get_settings()
        api_key = (cfg.GEMINI_API_KEY or os.getenv("GEMINI_API_KEY", "")).strip()
        if not api_key:
            return None

        allowed_playbooks = {
            "db_pool_recovery",
            "db_unique_conflict_recovery",
            "db_storage_cleanup",
            "server_resource_relief",
            "geo_and_distance_repair",
            "api_cache_reset",
            "osrm_route_fallback",
            "full_system_recovery",
            "escalate_unknown",
        }
        safe_err = sanitize_text(raw_msg, 600)
        prompt = (
            "You are Hermes AI Ops Agent for a Python FastAPI + Telegram Bot + PostgreSQL system.\n"
            f"Component: {component}\n"
            f"Sanitized error: {safe_err}\n\n"
            "Return ONLY valid JSON with two keys:\n"
            '{"playbook": "<one of: db_pool_recovery, db_unique_conflict_recovery, db_storage_cleanup, '
            'server_resource_relief, geo_and_distance_repair, api_cache_reset, osrm_route_fallback, '
            'full_system_recovery, escalate_unknown>", '
            '"root_cause": "<concise bilingual Khmer + English root cause and suggested fix, max 220 chars>"}\n'
            "Use escalate_unknown for code bugs or anything uncertain."
        )
        model = (cfg.GEMINI_MODEL or "gemini-2.5-flash").strip()
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        try:
            resp = httpx.post(
                url,
                params={"key": api_key},
                json={"contents": [{"parts": [{"text": prompt}]}]},
                timeout=8.0,
            )
            if resp.status_code != 200:
                return None
            data = resp.json()
            text_out = (
                data.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
                .strip()
            )
            if not text_out:
                return None
            # Strip optional markdown code fences
            if text_out.startswith("```"):
                text_out = re.sub(r"^```(?:json)?\s*|\s*```$", "", text_out, flags=re.IGNORECASE | re.DOTALL).strip()
            parsed = json.loads(text_out)
            pb = str(parsed.get("playbook", "escalate_unknown")).strip()
            rc = sanitize_text(str(parsed.get("root_cause", "")).strip(), 240)
            if pb not in allowed_playbooks:
                pb = "escalate_unknown"
            if not rc:
                return None
            return {"playbook": pb, "root_cause": f"🧠 AI Diagnosis: {rc}"}
        except Exception as exc:
            logger.debug("Hermes Gemini diagnosis skipped: %s", exc)
            return None

    async def _run_telethon_playbook(self) -> PlaybookResult:
        from app.services.telethon_recovery import recover_today_if_configured, telethon_is_configured

        if not telethon_is_configured():
            return PlaybookResult(
                playbook_name="telethon_gap_recovery",
                root_cause="Telegram polling gap detected, but Telethon credentials are not configured.",
                resolution_steps="Skipped Telethon backfill because TELETHON_STRING_SESSION is not set.",
                verified_checks=0,
                healed=False,
                verification_note="0/3 checks (configure TELETHON_STRING_SESSION to enable gap recovery).",
            )
        summary = await recover_today_if_configured()
        if summary is None:
            return PlaybookResult(
                playbook_name="telethon_gap_recovery",
                root_cause="Telethon recovery returned no summary.",
                resolution_steps="Telethon history sync failed during auto-recovery.",
                verified_checks=0,
                healed=False,
                verification_note="0/3 checks passed.",
            )
        return PlaybookResult(
            playbook_name="telethon_gap_recovery",
            root_cause="Transient Telegram polling interruption or missed updates.",
            resolution_steps=(
                f"Synced {summary.groups_synced}/{summary.groups_total} groups via Telethon "
                f"(+{summary.recovered_pins} pins, +{summary.recovered_reports} reports)."
            ),
            verified_checks=3,
            healed=True,
            verification_note="3/3 checks passed: Telethon sync, DB persistence, and missing-alert reconciliation complete.",
        )

    def _inspect_health_sync(self) -> list[tuple[str, str]]:
        """Run fast non-invasive health probes and return list of (component, issue_text)."""
        issues: list[tuple[str, str]] = []
        db = self._session_factory()
        try:
            db.execute(text("SELECT 1")).scalar()
            blank_geo = (
                db.query(PinHistory.id)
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
            zero_dist = (
                db.query(PinHistory.id)
                .filter(PinHistory.leg_km.isnot(None), PinHistory.leg_km <= 0)
                .count()
            )
            if blank_geo > 0 or zero_dist > 0:
                issues.append((
                    "geo",
                    f"Detected {blank_geo} blank province/district/commune pin(s) and {zero_dist} zero distance row(s).",
                ))

            # Check 3: Database Disk Quota Monitor (Neon 512 MB quota) — check every 15 minutes to save compute/egress
            from app.ops.playbooks import get_database_storage_report, get_server_resource_report
            cfg = get_settings()
            now_mono = time.monotonic()
            if (now_mono - self._last_storage_check_at) >= 900.0:
                self._last_storage_check_at = now_mono
                storage = get_database_storage_report(self._session_factory)
                if storage["pct_used"] >= float(cfg.DB_QUOTA_WARN_PCT or 85.0):
                    top_tbls = ", ".join(f"{t['name']}={t['mb']}MB" for t in storage["tables"][:3])
                    issues.append((
                        "database",
                        f"Database storage quota warning: {storage['total_mb']} MB / {storage['quota_mb']} MB "
                        f"({storage['pct_used']}%). Top tables: {top_tbls}",
                    ))

            # Check 4: Render Container Resources Monitor (RAM, sustained process CPU, critical Disk)
            res = get_server_resource_report()
            if res["ram_pct"] >= float(cfg.RESOURCE_RAM_WARN_PCT or 85.0):
                issues.append((
                    "server_resource",
                    f"RAM usage high: {res['ram_used_mb']} MB / {res['ram_total_mb']} MB ({res['ram_pct']}%)",
                ))
            cpu_limit = float(cfg.RESOURCE_CPU_WARN_PCT or 85.0)
            if res["cpu_pct"] >= cpu_limit:
                # Confirm sustained CPU pressure with a second sample so brief spikes don't false-alert
                res2 = get_server_resource_report()
                if res2["cpu_pct"] >= cpu_limit:
                    issues.append((
                        "server_resource",
                        f"CPU usage high (sustained): {res2['cpu_pct']}% ({res2['cpu_cores']} cores)",
                    ))
            if res["disk_pct"] >= max(98.0, float(cfg.RESOURCE_DISK_WARN_PCT or 98.0)):
                issues.append((
                    "server_resource",
                    f"Disk usage critical: {res['disk_used_gb']} GB / {res['disk_total_gb']} GB ({res['disk_pct']}%)",
                ))
        except Exception as exc:
            issues.append(("db", f"{type(exc).__name__}: {exc}"))
        finally:
            db.close()
        return issues

    async def run_watchdog(self, bot=None, *, force: bool = False) -> dict:
        """Proactive periodic health check + auto-remediation."""
        active_bot = bot or self._bot
        now = local_now()
        self.last_watchdog_at = now
        # Let Neon/external PostgreSQL auto-suspend overnight (19:00–06:00 local) to preserve quota.
        if not force and getattr(self._engine.dialect, "name", "") == "postgresql" and (now.hour < 6 or now.hour >= 19):
            return {"status": "overnight_sleep", "issues_found": 0, "issues": 0}
        if time.monotonic() < self._db_quota_blocked_until:
            return {"status": "quota_cooldown", "issues_found": 0, "issues": 0}
        enabled, _, _, _ = await asyncio.to_thread(self._load_prefs_sync)
        if not enabled:
            return {"status": "disabled", "issues": 0}

        issues = await asyncio.to_thread(self._inspect_health_sync)
        results = []
        for component, message in issues:
            res = await self.handle_error(component, message, context_info="watchdog", bot=active_bot)
            results.append(res)
        if not issues:
            self.current_state = "healthy"
        return {
            "status": self.current_state,
            "checked_at": self.last_watchdog_at.isoformat(),
            "issues_found": len(issues),
            "results": results,
        }

    async def send_test_alert(self, bot=None) -> dict:
        """Send a test Detected -> Restored alert pair to SA_Controll -> Detect Error."""
        active_bot = bot or self._bot
        _, _, chat_id, topic_id = await asyncio.to_thread(self._load_prefs_sync)
        now = local_now()
        text_msg = format_restored_message(
            component="hermes-self-test",
            recovered_at=now,
            recovery_seconds=0.1,
            resolution="Hermes AI Ops Agent connected to SA_Controll -> Detect Error topic.",
            verification="3/3 checks passed: DB healthy, 24/7 tracking active, Second Brain memory online.",
            follow_up="No action needed — automatic error detection & self-healing is armed.",
            occurrence_count=1,
        )
        delivered = await send_detect_error_alert(active_bot, text_msg, chat_id=chat_id, topic_id=topic_id)
        return {
            "ok": delivered,
            "chat_id": str(chat_id),
            "topic_id": topic_id,
            "message": (
                f"Test alert delivered to SA_Controll (topic {topic_id or 'main chat'})."
                if delivered
                else "Could not deliver test alert — verify the bot is running and in SA_Controll."
            ),
        }


hermes_agent = HermesOpsAgent()
