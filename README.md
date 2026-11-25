<div align="center">

# Dashboard-SA · Field Operations & Hermes AI Ops Platform

**24/7 Telegram Field Tracking Bot, Real-Time Operations Dashboard, and 7-Layer Autonomous Self-Healing AI Agent**

[![CI](https://github.com/phearomITE/Dashboard-SA/actions/workflows/ci.yml/badge.svg)](https://github.com/phearomITE/Dashboard-SA/actions/workflows/ci.yml)
[![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Vue 3](https://img.shields.io/badge/Vue-3-4FC08D?logo=vuedotjs&logoColor=white)](https://vuejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-336791?logo=postgresql&logoColor=white)](https://neon.tech/)
[![Render](https://img.shields.io/badge/Hosted%20on-Render-46E3B7?logo=render&logoColor=black)](https://dashboard-sa.onrender.com)
[![Hermes AI](https://img.shields.io/badge/Hermes%20AI-7--Layer%20Ops-7C3AED)](#hermes-ai--7-layer-autonomous-operations)

[Live Dashboard](https://dashboard-sa.onrender.com) · [Agent Safety Rules](AGENTS.md) · [Second Brain Memory](hermes_memory.md) · [Deployment Docs](docs/SERVER_DEPLOYMENT.md)

</div>

---

## Overview

**Dashboard-SA** (`telegram_sa_location_alert_bot`) is a full-stack field sales monitoring platform built for **68+ Telegram dealer groups** and **240+ Sales Assistants (SAs)** across Cambodia. It combines a high-concurrency Telegram bot, a real-time Vue 3 operations dashboard, and **Hermes AI** — an autonomous 7-layer AIOps agent that monitors availability, database/server resources, and security 24/7 with bilingual **Khmer + English** reporting.

---

## Key Features

| Module | Capabilities |
| :--- | :--- |
| **24/7 Field Tracking** | Captures GPS location pins, outlet sale photos, product quantities, and follow-up reasons across all Telegram groups 24/7 (including weekends & holidays). |
| **Live Map & Road Routing** | Interactive satellite map with 65 dealer origins, sequential daily route legs (`Dealer SRP1 → Outlet 1 → Outlet 2`), OSRM road-distance routing, Province/District/Commune geocoding with nearest-commune fallback, and CSV export. |
| **Daily Sales Report** | Real-time SKU availability matrix (`By Region` & `By Dealer`), unified DataBar scaling, and formatted 2-sheet Excel (`.xlsx`) export. |
| **Miss Report & Holidays** | Automated Mon–Fri 20-minute missing-report follow-ups per shift (`6:30am-4:30pm`, `7:00am-5:00pm`, `7:30am-5:00pm`, `9:00am-8:00pm`), editable Cambodia Public Holidays (Khmer Calendar auto-skip), Annual Leave (`/AL`), and 1-click pause/resume controls. |
| **Telethon History Recovery** | Scheduled nightly (`23:00 ICT`) and on-demand Telegram history backfill so missed pins/photos during outages are recovered automatically. |
| **Hermes AI (7-Layer Ops)** | 1-minute watchdog across **Downtime**, **Resources** (Neon DB quota + Render CPU/RAM/Disk/Network), and **Security** (SQLi/XSS/brute-force IP blocker), with Semantic Second Brain memory (`≥ 80%` match), Multi-Step Sub-Task Planner, and bilingual alerts to `SA_Controll → Detect Error`. |

---

## Architecture

```mermaid
flowchart LR
    TG["Telegram Groups (68 Groups / 240+ SAs)"] --> BOT["Python Backend\nFastAPI + PTB + APScheduler"]
    UI["Vue 3 Operations Dashboard"] <--> BOT
    BOT <--> DB[("Neon PostgreSQL\n512 MB · Second Brain")]
    BOT <--> HERMES["Hermes AI Ops Agent\n7-Layer Self-Healing"]
    HERMES --> ALERT["SA_Controll → Detect Error\nBilingual Khmer + English"]
    HERMES --> RENDER["Render Deploy Hook\nAuto-Redeploy"]
```

### Hermes AI — 7-Layer Autonomous Operations

| Layer | Modules | Responsibility |
| :--- | :--- | :--- |
| **1. Interface & Perception** | `app/bot/handlers.py`, `app/dashboard/api.py`, `dashboard/src/` | Telegram commands, REST API, Vue 3 UI, Telethon recovery |
| **2. Brain & Planning** | `app/ops/hermes_agent.py`, `AGENTS.md` | Playbook classifier, Multi-Step Sub-Task Planner, optional Gemini LLM root-cause diagnosis |
| **3. Memory & Knowledge** | `incident_memory` (`app/database/models.py`), `hermes_memory.md` | Exact + `≥ 80%` Semantic Similarity Second Brain memory, bounded history |
| **4. Tools & Playbooks** | `app/ops/playbooks.py`, `app/ops/notifier.py` | 9 allowlisted non-destructive playbooks (`db_pool_recovery`, `db_unique_conflict_recovery`, `db_storage_cleanup` + `VACUUM ANALYZE`, `server_resource_relief` + Linux `malloc_trim(0)`, `geo_and_distance_repair`, `full_system_recovery`, `render_hosting_redeploy`) + `3/3` verification |
| **5. Orchestration** | `app/main.py`, `scripts/hermes_autonomous_pipeline.py` | 1-min Render watchdog, lockfile, circuit breaker (`3× / 30 min`), 15-min escalation deduplication |
| **6. Guardrails & Security** | `app/ops/security_guard.py`, `AGENTS.md` | Two-Layer approval boundaries, bounded IP brute-force/XSS/SQLi auto-blocker, full secret redaction |
| **7. Observability & Evals** | `app/core/telemetry.py`, `scripts/validate_hermes_agent.py` | OpenTelemetry spans, container CPU/RAM/Disk/Network telemetry, automated regression suite |

---

## Operator Telegram Commands

| Command | Description |
| :--- | :--- |
| `/db_size` | Live Neon PostgreSQL storage (`MB / 512 MB`), connections, Render container `CPU / RAM / Disk / Network I/O`, top tables, and unused-table audit |
| `/db_purge [days]` | Safely purges transient log rows older than `days` (default `30`) + `VACUUM (ANALYZE)` without touching sales, check-ins, roster, holidays, or AL |
| `/clean_all [days]` | 1-command cleanup for **both** Neon DB transient logs and Render Server RAM (`gc.collect()` + Linux `malloc_trim(0)`) |
| `/hermes_status` | Live Hermes AI state, Auto-Heal status, `Detect Error` Topic ID, and Second Brain incident counts |
| `/security_status` | Live Hermes Security Guard report (active blocked IPs and total blocked attack requests) |
| `/stop_miss_alert` / `/start_miss_alert` | Stop or resume **only** SA missing-report follow-up alerts while keeping 24/7 tracking & Hermes AI active (`/miss_alert [on\|off]` also supported) |
| `/set_error_topic` | Bind `SA_Controll → Detect Error` forum topic for all Hermes alerts |
| `/AL <Name>` | Mark an SA on Annual Leave (supports `Morning`, `Afternoon`, `off`) |

---

## Project Structure

```text
Dashboard-SA/
├── app/
│   ├── bot/              # Telegram command & message handlers
│   ├── core/             # Config, structured logging, OpenTelemetry
│   ├── dashboard/        # FastAPI REST API, Daily Sales Report, imports
│   ├── data/             # Cambodia GeoJSON boundaries, SKU catalog, roster helpers
│   ├── database/         # SQLAlchemy engine, ORM models, safe migrations
│   ├── ops/              # Hermes AI agent, playbooks, security guard, notifier
│   ├── scheduler/        # 20-min alert jobs, daily reset, nightly recovery
│   └── services/         # Live Map routing, geography, Telethon, Khmer holidays
├── dashboard/            # Vue 3 + Vite frontend (Live Map, Report Daily, Settings)
├── deploy/               # Auxiliary Docker Compose & env templates
├── docs/                 # Deployment, tunnel, and historical release notes
├── scripts/              # Validation suites, Telethon session generator, 1-min pipeline
├── sql/                  # Maintenance SQL utilities
├── templates/            # Excel export templates
├── AGENTS.md             # Two-Layer autonomous ops & safety contract
├── Dockerfile            # Multi-stage Node 22 + Python 3.12 production image
├── hermes_memory.md      # Bounded Second Brain autonomous fix log
├── render.yaml           # Render Blueprint (auto-deploy & health check)
└── requirements.txt      # Python backend dependencies
```

---

## Quick Start

### 1. Local Development
```bash
cp deploy/.env.server.example .env
# Fill in TELEGRAM_BOT_TOKEN and DATABASE_URL in .env
docker compose up -d --build
# Dashboard opens at http://127.0.0.1:8080
```

### 2. Cloud Deployment (Render + Neon PostgreSQL)
Set the following environment variables in **Render → Environment** (never commit secrets to Git):
- `DATABASE_URL` — Neon PostgreSQL connection string (`sslmode=require`)
- `TELEGRAM_BOT_TOKEN` — Telegram Bot API token
- `RENDER_API_KEY`, `RENDER_SERVICE_ID`, `RENDER_DEPLOY_HOOK` — Enables Hermes automatic hosting redeploy & log audits
- `GEMINI_API_KEY` *(optional)* — Enables bilingual Khmer + English LLM diagnosis on brand-new unknown errors

### 3. Verification & Regression Suite
```bash
python -m compileall -q app
python scripts/validate_hermes_agent.py
python scripts/validate_project.py
```

---

## Documentation
- [AGENTS.md](AGENTS.md) — Two-Layer Hermes AI Ops & Safety Rules
- [docs/SERVER_DEPLOYMENT.md](docs/SERVER_DEPLOYMENT.md) — Production server deployment & backups
- [docs/QUICK_SERVER_DEPLOYMENT.md](docs/QUICK_SERVER_DEPLOYMENT.md) — Quick server setup
- [docs/QUICK_TUNNEL_TESTING.md](docs/QUICK_TUNNEL_TESTING.md) — Temporary Cloudflare Tunnel testing
