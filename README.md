<div align="center">

# Dashboard-SA · Field Operations & Hermes AI Ops Platform

**100% Cloudflare-Native 24/7 Telegram Field Tracking Bot, Real-Time Vue 3 Operations Dashboard, and Autonomous Hermes AI Ops Agent**

[![CI](https://github.com/phearomITE/Dashboard-SA/actions/workflows/ci.yml/badge.svg)](https://github.com/phearomITE/Dashboard-SA/actions/workflows/ci.yml)
[![Cloudflare Workers](https://img.shields.io/badge/Hosted%20on-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)](https://dashboard-sa.dashboard-sa-kh.workers.dev)
[![Cloudflare D1](https://img.shields.io/badge/Database-Cloudflare%20D1%20(5GB)-F38020?logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/d1/)
[![Cloudflare KV](https://img.shields.io/badge/Edge%20Cache-Workers%20KV-F38020?logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/kv/)
[![Vue 3](https://img.shields.io/badge/Vue-3-4FC08D?logo=vuedotjs&logoColor=white)](https://vuejs.org/)
[![Hermes AI](https://img.shields.io/badge/Hermes%20AI-Quota%20Guard%20%26%20Ops-7C3AED)](#hermes-ai--autonomous-operations)

[Live Dashboard](https://dashboard-sa.dashboard-sa-kh.workers.dev) · [Report Daily](https://dashboard-sa.dashboard-sa-kh.workers.dev/#report-daily) · [Live Map](https://dashboard-sa.dashboard-sa-kh.workers.dev/#live-map) · [Agent Safety Rules](AGENTS.md) · [Second Brain Memory](hermes_memory.md)

</div>

---

## Overview

**Dashboard-SA** (`telegram_sa_location_alert_bot`) is a full-stack field sales monitoring platform built for **69 Telegram dealer groups** and **242+ Sales Assistants (SAs)** across Cambodia. It runs **100% on Cloudflare's Edge ($0/month Free Tier)** — combining **Cloudflare Workers**, **Cloudflare D1 (`dashboard-sa-db`, 5 GB)**, **Workers KV (`dashboard-sa-assets`)**, **Telegram Webhook**, **5-minute Cron Triggers**, a **Vue 3** operations dashboard, and **Hermes AI** with bilingual **Khmer + English** reporting.

---

## Key Features

| Module | Capabilities |
| :--- | :--- |
| **24/7 Telegram Webhook** | Captures GPS location pins, outlet sale photos, product quantities, and follow-up reasons across all 69 groups 24/7 at `0ms` cold start on Cloudflare Workers. |
| **Live Map & Road Routing** | Interactive satellite map with 65 dealer origins, sequential daily route legs (`Dealer SRP1 → Outlet 1 → Outlet 2`), OSRM road-distance routing, clickable **Total Group / Active** detail modal, and `<18 Red / >=18 Green` Z→A SA sorting. |
| **Report Daily (2 Sub-Pages)** | **1. Performance Outlet:** `By Region (R1–R8)`, `By Dealer`, and `Performance By Individual SA (ALL)` with 3-sheet Excel & CSV export.<br>**2. Performance Product:** `Daily Report Count Outlet` across 24 canonical products (`1 carton = 0.5 outlet`, `>=2 cartons = 1 outlet`). |
| **Auto-AL (16:00 PM) & Holidays** | Automatically marks inactive SAs as Annual Leave (`AL = Total All SA - Active`) starting at `16:00 PM ICT` across Overview, Live Map, Report Daily, and Annual Leave; auto-skips weekends & the official **21-day 2026 Cambodia Public Holidays** (`Feb 17–19` CNY substitutes). |
| **Master SA & Controllers** | Editable 242-SA roster with Employee IDs, working shifts, break alerts, regional/dealer controllers, and CSV/Excel import & export. |
| **Hermes AI & Quota Guard** | Monitors D1 `Total databases`, `Rows read`, `Rows written`, `Total storage`, and `Metered storage`. At **≥ 80%**, auto-enables 5-min Aggressive Edge Cache, Write-Saver Mode, or >30d log purge and alerts `SA_Controll → Detect Error` (Topic `2300`). |

---

## Architecture (100% Cloudflare-Native)

```mermaid
flowchart LR
    TG["Telegram Groups (69 Groups / 242+ SAs)"] -->|Webhook + 5m Cron| CW["Cloudflare Worker\ndashboard-sa (SIN Edge)"]
    UI["Vue 3 Dashboard (Workers KV)"] <-->|L1 MEM + L2 KV Cache| CW
    CW <--> D1[("Cloudflare D1\n5 GB APAC · 16 Tables")]
    CW <--> HERMES["Hermes AI Quota Guard\nAuto-Protect >= 80%"]
    HERMES --> ALERT["SA_Controll → Detect Error\nBilingual Khmer + English"]
```

---

## Operator Telegram Commands

| Command | Description |
| :--- | :--- |
| `/db_size` | Live Cloudflare D1 storage (`MB / 5 GB`), `Rows read / 5,000,000`, `Rows written / 100,000`, `Metered storage`, Hermes Quota Guard state, and Top Tables |
| `/db_purge [days]` | Safely purges transient log rows older than `days` (default `30`) without touching Master SA, pins, reports, groups, holidays, or AL |
| `/hermes_status` | Live Hermes AI & Cloudflare D1 Quota Guard status |
| `/stop_miss_alert` / `/start_miss_alert` | Pause or resume SA missing-report follow-up alerts while keeping 24/7 tracking ON |
| `/break_bot_1h` / `/break_bot_2h` / `/resume_bot` | Temporarily pause or resume scheduled alerts |
| `/set_error_topic` | Bind `SA_Controll → Detect Error` forum topic for all Hermes alerts |
| `/AL [morning\|afternoon\|off]` | Mark or cancel Annual Leave for an SA |
| `/status` / `/dashboard` / `/myid` / `/chatid` | Quick group status, dashboard link, and ID lookup |

---

## Project Structure

```text
Dashboard-SA/
├── cloudflare-worker/    # 100% Cloudflare-Native runtime (Workers + D1 + KV + Telegram Webhook + Cron)
│   ├── worker.js         # Edge router, L1 MEM + L2 KV API cache, D1 usage tracker, KV static server
│   ├── api_reports.js    # Report Daily (Outlet + Product), Live Map, Analytics, Activity, Miss Report
│   ├── api_workspace.js  # Workspace snapshot, Profile Photos, Master SA / Holidays / Settings CRUD
│   ├── telegram_bot.js   # Telegram Webhook, /db_size, Hermes >=80% Quota Guard, 20-min Cron alerts
│   └── helpers.js        # Product/SKU parsers, Cambodia UTC+7 time, Excel XML builder
├── dashboard/            # Vue 3 + Vite frontend (Overview, Live Map, Miss Report, Report Daily, Master SA)
├── app/                  # Python 3.12 backend, Telethon history recovery, & validation modules
├── deploy/               # Deployment scripts & Cloudflare edge templates
├── docs/                 # Deployment & release documentation
├── scripts/              # sync_to_cloudflare_d1.py, Telethon recovery, & regression suites
├── AGENTS.md             # Two-Layer autonomous ops & safety contract
└── hermes_memory.md      # Bounded Second Brain autonomous fix log
```

---

## Live Endpoints & Tools

- **Dashboard:** https://dashboard-sa.dashboard-sa-kh.workers.dev
- **Cloudflare Health:** https://dashboard-sa.dashboard-sa-kh.workers.dev/cf-health
- **Cloudflare D1 Status:** https://dashboard-sa.dashboard-sa-kh.workers.dev/cf-d1-status
- **Full D1 Sync Utility:** `python scripts/sync_to_cloudflare_d1.py`
