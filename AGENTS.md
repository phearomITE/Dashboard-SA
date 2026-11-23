# AGENTS.md — Hermes AI Autonomous Ops & Safety Rules

This document defines the **Two-Layer Agent Architecture**, **3-Pillar Monitoring**, and **Hard Safety Boundaries** for all AI agents (Hermes AI Ops Agent, autonomous pipelines, and developer agents) operating on `Dashboard-SA` (`telegram_sa_location_alert_bot`).

---

## 1. Two-Layer Agent Design

### Layer 1 — Autonomous Detection & Safe Self-Healing (No Human Standby Needed)
Hermes AI runs 24/7 (1-minute watchdog on Render + event hooks) across **3 Pillars**:
1. **Downtime (`Availability`)** — `/healthz`, Telegram Bot polling health, DB connectivity (`SELECT 1`), OSRM road routing, and Render deploy status.
2. **Resource (`Capacity`)** — Neon PostgreSQL `pg_database_size(current_database())` vs. **512 MB** quota, active connections, plus Render Server **CPU %**, **RAM (512 MB container limit)**, **Disk %**, and **Network I/O** every 1 minute.
3. **Security (`Defense`)** — Brute-force burst detection (>20× HTTP 401/403/404 in 60s), SQLi/XSS/path-traversal/scanner probe blocking (`/.env`, `/wp-admin`, `<script>`, `UNION SELECT`), with automatic 30-minute IP blocks + Telegram alerts.

**Allowlisted Autonomous Playbooks (Layer 1 — Auto-Execute + 3× Verification):**
- `db_pool_recovery`: Dispose stuck SQLAlchemy pool + terminate own role's `idle in transaction` > 120s + 3× `SELECT 1`.
- `db_unique_conflict_recovery`: Reset rolled-back DB session state after concurrent `UniqueViolation` + 3× `SELECT 1`.
- `db_storage_cleanup`: When Neon DB >= 85% of 512 MB, purge ONLY transient log rows older than 30 days (`missing_sale_photo_alerts`, `voice_reason_history`, old resolved `incident_memory` beyond top 50) + `VACUUM (ANALYZE)` + 3× verify.
- `server_resource_relief`: When Render RAM >= 85% or CPU >= 85% or Disk >= 90%, alert `SA_Controll -> Detect Error`, clear caches, run `gc.collect()`, dispose idle DB pool + 3× verify.
- `geo_and_distance_repair`: Backfill blank `Province/District/Commune` via nearest-commune fallback and fix `leg_km <= 0` to `0.01 km` + 3× verify.
- `api_cache_reset`: Clear dashboard in-memory caches + 3× `SELECT 1`.
- `osrm_route_fallback`: Clear stale OSRM route cache + 3× endpoint check.
- `telethon_gap_recovery`: Sync today's Telegram history if `TELETHON_STRING_SESSION` is configured.
- `render_hosting_redeploy`: Trigger Render Deploy Hook (respecting 15-minute cooldown and skipping if a deploy is already in progress).
- `security_ip_block`: Block abusive IP at FastAPI middleware layer for 30 minutes and alert `SA_Controll -> Detect Error`.

### Layer 2 — Human-Approval-Only Actions (NEVER Execute Autonomously)
If an issue falls outside Layer 1, Hermes MUST stop, record it in **Second Brain** (`incident_memory` + `hermes_memory.md`), and escalate to **`SA_Controll -> Detect Error` (Topic ID `2300`)** for human review:
- **NEVER** `DROP`, `TRUNCATE`, or bulk-delete core business tables (`sa_list`, `sa_users`, `pin_history`, `sale_photo_reports`, `dealer_locations`, `telegram_groups`, `regional_controllers`, `public_holidays`).
- **NEVER** drop unknown/orphan tables automatically — report them in `/db_size` and wait for human approval.
- **NEVER** modify, expose, or commit `.env`, `.env.server`, `DATABASE_URL`, `TELEGRAM_BOT_TOKEN`, `RENDER_API_KEY`, `RENDER_DEPLOY_HOOK`, or `TELETHON_STRING_SESSION`.
- **NEVER** push unverified code changes — every autonomous code patch must pass `compileall`, `scripts/validate_hermes_agent.py`, and `scripts/validate_project.py` (revert on failure, max 3 attempts).
- **NEVER** loop infinitely — enforce circuit breaker (max 3 auto-heal attempts per signature in 30 minutes; 15-minute Render redeploy cooldown).

---

## 2. Second Brain Memory & Continuous Learning
- Every detected incident, root cause, playbook, verification count (`3/3`), and recovery time is stored in PostgreSQL (`incident_memory`) and documented in `hermes_memory.md`.
- When a learned signature recurs, Hermes skips classification and immediately executes the proven playbook.
- All Telegram notifications to `SA_Controll -> Detect Error` (Topic `2300`) must be **bilingual Khmer + English** and sanitized to redact any secrets/passwords/tokens.

---

## 3. Operator Telegram Commands
- `/hermes_status` — Live Hermes AI state, Auto-Heal status, Topic ID, and Second Brain incident counts.
- `/db_size` — Live Aiven PostgreSQL storage usage (`MB / 1024 MB`, `%`), active connections (`X / 20`), top tables by size, and any unused/orphan tables detected.
- `/db_purge` — Safely purge old transient logs (>30 days: `missing_sale_photo_alerts`, `voice_reason_history`, old resolved `incident_memory` beyond top 50) + `VACUUM (ANALYZE)` without touching any core sales/check-in/roster/group/holiday/AL tables.
- `/security_status` — Live Hermes Security Guard report (currently blocked IPs, total blocked requests, recent attack probes).
- `/set_error_topic` — Bind `SA_Controll -> Detect Error` topic for all Hermes alerts.
