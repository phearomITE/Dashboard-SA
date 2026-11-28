"""Sync all 16 PostgreSQL tables from Dashboard-SA into Cloudflare D1 (dashboard-sa-db)."""
from __future__ import annotations

from datetime import date, datetime
import os
import sys
import httpx
from sqlalchemy import text

from app.core.config import get_settings
from app.database.database import engine

ALL_TABLES = [
    "applied_sa_masters",
    "products",
    "monitoring_preferences",
    "telegram_groups",
    "dealer_locations",
    "public_holidays",
    "regional_controllers",
    "controller_group_assignments",
    "sa_alert_exclusions",
    "sa_list",
    "sa_users",
    "incident_memory",
    "voice_reason_history",
    "missing_sale_photo_alerts",
    "pin_history",
    "sale_photo_reports",
]


def _serialize(v):
    if v is None:
        return None
    if isinstance(v, bool):
        return 1 if v else 0
    if isinstance(v, (datetime, date)):
        return v.isoformat()
    if isinstance(v, (int, float, str)):
        return v
    return str(v)


def sync_all_tables_to_d1(
    worker_url: str | None = None,
    sync_secret: str | None = None,
    batch_size: int = 80,
) -> dict:
    settings = get_settings()
    base = (worker_url or os.getenv("CF_D1_SYNC_URL") or getattr(settings, "CF_D1_SYNC_URL", "") or "https://dashboard-sa.dashboard-sa-kh.workers.dev").rstrip("/")
    secret = (sync_secret or os.getenv("CF_D1_SYNC_SECRET") or getattr(settings, "CF_D1_SYNC_SECRET", "") or "").strip()
    if not secret:
        raise RuntimeError("CF_D1_SYNC_SECRET is not configured.")

    endpoint = f"{base}/cf-d1-sync"
    headers = {"X-Sync-Secret": secret, "Content-Type": "application/json"}
    summary = {}

    with httpx.Client(timeout=60.0) as client, engine.connect() as conn:
        for table in ALL_TABLES:
            res = conn.execute(text(f'SELECT * FROM "{table}"'))
            cols = list(res.keys())
            rows = res.fetchall()
            if not rows:
                summary[table] = 0
                continue

            col_sql = ", ".join(f'"{c}"' for c in cols)
            placeholders = ", ".join("?" for _ in cols)
            insert_sql = f'INSERT OR REPLACE INTO "{table}" ({col_sql}) VALUES ({placeholders})'

            sent = 0
            for i in range(0, len(rows), batch_size):
                chunk = rows[i : i + batch_size]
                stmts = [
                    {"sql": insert_sql, "params": [_serialize(v) for v in row]}
                    for row in chunk
                ]
                r = client.post(endpoint, headers=headers, json={"statements": stmts})
                r.raise_for_status()
                sent += len(chunk)
            summary[table] = sent
            print(f"SYNCED {table}: {sent} rows", flush=True)

    return summary


if __name__ == "__main__":
    out = sync_all_tables_to_d1()
    print("TOTAL_SYNCED:", sum(out.values()), "rows across", len(out), "tables")
