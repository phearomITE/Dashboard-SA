# Hermes AI Autonomous Ops Memory (`hermes_memory.md`)

> Persistent Second Brain log for `telegram_sa_location_alert_bot` (`https://dashboard-sa.onrender.com`).
> **Guardrails:** Never commit `.env` or secrets. Never delete or truncate production databases. Max 3 fix attempts per error before escalating to `SA_Controll -> Detect Error` (Topic ID `2300`).

---

## Known Incident Patterns & Proven Fixes

### 1. PostgreSQL Connection Pool Exhaustion (`QueuePool` / `remaining connection slots`)
- **Signature:** `OperationalError` / `QueuePool limit of size ... overflow ... reached` / `remaining connection slots are reserved`
- **Root Cause:** Aiven Free Tier has a strict connection limit (~20 total). High dashboard polling or oversized pool exhausts slots.
- **Proven Fix:**
  - Keep `DB_POOL_SIZE=4`, `DB_MAX_OVERFLOW=3`, `DB_POOL_RECYCLE=120` in `app/core/config.py`.
  - Runtime self-heal: `db_pool_recovery` (`engine.dispose()` + terminate stale `idle in transaction` > 120s + 3x `SELECT 1`).

### 2. Concurrent Telegram Group Insert (`UniqueViolation` on `ix_telegram_groups_group_id`)
- **Signature:** `IntegrityError: (psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint "ix_telegram_groups_group_id"`
- **Root Cause:** Two concurrent Telegram updates arrive for a newly seen group and both attempt `INSERT INTO telegram_groups`.
- **Proven Fix:**
  - `register_group()` in `app/services/user_service.py` catches `IntegrityError`, calls `db.rollback()`, re-queries `TelegramGroup`, and updates safely.
  - Runtime self-heal: `db_unique_conflict_recovery` (dispose rolled-back pool state + 3x `SELECT 1`).

### 3. Blank Province / District / Commune or `Distance = 0` Check-ins
- **Signature:** `pin_history` rows with `province/district/commune` NULL/empty or `leg_km <= 0`.
- **Root Cause:** Coastal/border coordinates fall slightly outside GeoJSON polygons or consecutive pins are identical.
- **Proven Fix:**
  - `app/services/map_geography.py` uses nearest-commune fallback; `app/services/live_map.py` enforces positive `leg_km >= 0.01`.
  - Runtime self-heal: `geo_and_distance_repair` (backfill + 3x invariant verification).

### 4. Sync `claim_command()` Awaited in Telegram Handler
- **Signature:** `TypeError: object bool can't be used in 'await' expression`
- **Root Cause:** `claim_command(update, context, name)` in `app/bot/handlers.py` is synchronous (returns `bool`), not `async`.
- **Proven Fix:** Call `if not claim_command(update, context, ...):` without `await`.

---

## Autonomous Pipeline Fix Log
<!-- New autonomous fixes verified by tests will be appended below automatically -->
