# scripts/recover_to_cloudflare_d1.py
# Recovers missed Telegram GPS pins and sale photo reports from all 65 SA groups via Telethon
# and pushes them safely into Cloudflare D1 (deduplicated, zero duplicates).

import argparse
import asyncio
import json
import math
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path
from dotenv import load_dotenv
from telethon import TelegramClient
from telethon.sessions import StringSession

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env", override=False)

ICT = timezone(timedelta(hours=7))
GROUP_RE = re.compile(r"^R[1-8][\s_-]*(?:SA|COMMANDO)[\s_-]*[A-Z0-9]{3,8}", re.I)


def load_geo_grid():
    """Load local kh_villages.json + Location_All.xlsx if present (optional in cloud CI)."""
    com_info = {}
    grid = {}
    loc_xlsx = ROOT / "private-data/Location_All.xlsx"
    vil_json = ROOT / "private-data/kh_villages.json"
    if loc_xlsx.exists():
        import openpyxl
        wb = openpyxl.load_workbook(loc_xlsx, read_only=True)
        ws = wb.active
        for i, r in enumerate(ws.iter_rows(values_only=True)):
            if i == 0:
                continue
            com_en = str(r[8] or "").strip()
            if com_en:
                com_info[com_en.lower()] = (str(r[2] or "").strip(), str(r[5] or "").strip(), com_en)
        wb.close()
    if vil_json.exists():
        rows = json.loads(vil_json.read_text(encoding="utf-8"))
        for v in rows:
            k = (math.floor(v[0] * 10), math.floor(v[1] * 10))
            grid.setdefault(k, []).append(v)
    return grid, com_info


def resolve_geo(grid, com_info, lat, lon):
    bx, by = math.floor(lat * 10), math.floor(lon * 10)
    best, best_d2 = None, 1e9
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for v in grid.get((bx + dx, by + dy), ()):
                d2 = (v[0] - lat) ** 2 + (v[1] - lon) ** 2
                if d2 < best_d2:
                    best_d2 = d2
                    best = v
    if not best or best_d2 > 0.04:
        return ("", "", "")
    com_en = best[4] or ""
    hit = com_info.get(com_en.lower())
    if hit:
        return hit
    return ("", "", com_en)


def parse_group_reg_dealer(title: str):
    m = re.match(r"^(R[1-8])[\s_-]*(?:SA)?[\s_-]*([A-Z]{2,4}[\s_-]*\d{1,2})", title.strip().upper())
    if m:
        return m.group(1), re.sub(r"[\s_-]", "", m.group(2))
    m2 = re.search(r"\b(R[1-8])\b", title.upper())
    return (m2.group(1) if m2 else ""), ""


def window_bounds(dt_ict: datetime):
    b = (dt_ict.minute // 20) * 20
    s = dt_ict.replace(minute=b, second=0, microsecond=0)
    e = s + timedelta(minutes=20)
    return s.strftime("%Y-%m-%dT%H:%M:%S"), e.strftime("%Y-%m-%dT%H:%M:%S")


def looks_like_sale_form(txt: str):
    t = (txt or "").lower()
    return ("outlet" in t and ("dealer" in t or "id" in t)) or "carton" in t or "selling" in t


def extract_details(txt: str):
    out = {}
    for ln in (txt or "").splitlines():
        if ":" in ln:
            k, v = ln.split(":", 1)
            out[k.strip().lower()] = v.strip()
    return out


def reason_statement(msg, replied, group_id):
    """Restore an explicit alert reply for its original sender and alert window."""
    text = (msg.message or "").strip()
    alert_text = (replied.message or "").strip()
    if not text or looks_like_sale_form(text):
        return None
    window = re.search(r"^⏰ Missing Sale Photo / GPS \(\d{2}:\d{2} - (\d{2}:\d{2})\)", alert_text)
    legacy = None
    if not window and alert_text.startswith("➡️🔴"):
        legacy = re.search(r"^Time Submitted: .* - (\d{1,2}:\d{2} [AP]M)", alert_text, re.M)
    if not window and not legacy:
        return None
    end_time = window.group(1) if window else datetime.strptime(legacy.group(1), "%I:%M %p").strftime("%H:%M")
    window_end = replied.date.astimezone(ICT).strftime("%Y-%m-%dT") + end_time + ":00"
    reason = re.sub(r"(?<!\w)@[A-Za-z0-9_]{5,32}\b", " ", text)
    reason = " ".join(reason.split()).strip(" |,-")
    if not reason:
        return None
    stamp = (msg.edit_date or msg.date).astimezone(ICT).strftime("%Y-%m-%dT%H:%M:%S")
    return {
        "sql": """UPDATE missing_sale_photo_alerts
                  SET reason_text = ?, reason_submitted_at = ?, reason_message_id = ?
                  WHERE group_id = ? AND telegram_user_id = ?
                    AND (alert_message_id = ? OR (alert_message_id IS NULL AND window_end = ?))
                    AND (reason_submitted_at IS NULL OR reason_submitted_at <= ?)
                    AND (reason_message_id IS NOT ? OR reason_text IS NOT ?)
                    AND EXISTS (SELECT 1 FROM sa_users
                                WHERE group_id = ? AND telegram_user_id = ? AND is_from_list = 1)""",
        "params": [reason, stamp, int(msg.id), int(group_id), int(msg.sender_id),
                   int(replied.id), window_end, stamp, int(msg.id), reason, int(group_id), int(msg.sender_id)],
    }


async def scrape_history(dates_windows):
    api_id = int(os.environ["TELETHON_API_ID"])
    api_hash = os.environ["TELETHON_API_HASH"]
    sess = os.environ["TELETHON_STRING_SESSION"]
    grid, com_info = load_geo_grid()

    client = TelegramClient(StringSession(sess), api_id, api_hash)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise RuntimeError("TELETHON_STRING_SESSION is not authorized!")

        dialogs = await client.get_dialogs(limit=500)
        sa_groups = []
        for d in dialogs:
            if d.is_group or d.is_channel:
                title = (d.name or "").strip()
                if GROUP_RE.match(title):
                    sa_groups.append((d.id, title, d.entity))
        print(f"Found {len(sa_groups)} SA Telegram groups via Telethon.")

        # Compute overall min/max UTC bounds
        bounds = []
        for day_str, t_from, t_to in dates_windows:
            dt_s = datetime.strptime(f"{day_str} {t_from}", "%Y-%m-%d %H:%M").replace(tzinfo=ICT)
            dt_e = datetime.strptime(f"{day_str} {t_to}", "%Y-%m-%d %H:%M").replace(tzinfo=ICT)
            if dt_e < dt_s:
                raise ValueError("Recovery end time must follow the start time")
            bounds.append((dt_s, dt_e + timedelta(minutes=1)))
        min_dt = min(b[0] for b in bounds)
        max_dt = max(b[1] for b in bounds)

        pins = []
        reports = []
        reasons = []
        seen_albums = set()

        for idx, (gid, title, entity) in enumerate(sa_groups, 1):
            reg, dlr = parse_group_reg_dealer(title)
            g_pins = 0
            g_reps = 0
            async for msg in client.iter_messages(entity, offset_date=max_dt, limit=None):
                if not msg.date:
                    continue
                dt_ict = msg.date.astimezone(ICT)
                if dt_ict < min_dt:
                    break
                if not any(s <= dt_ict < e for s, e in bounds):
                    continue
                if not msg.sender_id or (msg.sender and getattr(msg.sender, "bot", False)):
                    continue

                tid = int(msg.sender_id)
                sender = msg.sender
                fname = " ".join(filter(None, [getattr(sender, "first_name", ""), getattr(sender, "last_name", "")])).strip() or getattr(sender, "username", "") or str(tid)
                uname = getattr(sender, "username", None)
                iso = dt_ict.strftime("%Y-%m-%dT%H:%M:%S")
                ws, we = window_bounds(dt_ict)
                txt = (msg.message or "").strip()

                # 1. GPS location pin
                if msg.geo:
                    lat = float(msg.geo.lat)
                    lon = float(msg.geo.long)
                    prov, dist, comm = resolve_geo(grid, com_info, lat, lon)
                    pins.append({
                        "telegram_user_id": tid,
                        "group_id": int(gid),
                        "group_name": title,
                        "name": fname,
                        "username": uname,
                        "lat": lat,
                        "lon": lon,
                        "map_link": f"https://maps.google.com/?q={lat},{lon}",
                        "pinned_at": iso,
                        "event_at": iso,
                        "region": reg or None,
                        "dealer": dlr or None,
                        "province": prov or None,
                        "district": dist or None,
                        "commune": comm or None,
                        "window_start": ws,
                        "window_end": we,
                        "msg_id": int(msg.id),
                    })
                    g_pins += 1

                # 2. Photo or sale form report
                has_photo = bool(msg.photo)
                if has_photo or (txt and not txt.startswith("/") and looks_like_sale_form(txt)):
                    if msg.grouped_id and not txt:
                        ak = (gid, tid, int(msg.grouped_id))
                        if ak in seen_albums:
                            continue
                        seen_albums.add(ak)
                    elif msg.grouped_id:
                        seen_albums.add((gid, tid, int(msg.grouped_id)))
                    reports.append({
                        "telegram_user_id": tid,
                        "group_id": int(gid),
                        "group_name": title,
                        "name": fname,
                        "username": uname,
                        "caption": txt or None,
                        "telegram_message_id": int(msg.id),
                        "submitted_at": iso,
                        "window_start": ws,
                        "window_end": we,
                    })
                    g_reps += 1
                elif txt and not txt.startswith("/") and msg.is_reply:
                    replied = await msg.get_reply_message()
                    if replied:
                        sender = await replied.get_sender()
                        if getattr(sender, "bot", False):
                            statement = reason_statement(msg, replied, gid)
                            if statement:
                                reasons.append(statement)

            if g_pins or g_reps:
                print(f"  Group {idx}/{len(sa_groups)}: {g_pins} pins, {g_reps} reports")

        return pins, reports, reasons
    finally:
        await client.disconnect()


def push_to_d1(pins, reports, reasons=None, max_rows_written=20000):
    url = os.environ.get("CF_D1_SYNC_URL", "https://dashboard-sa.dashboard-sa-kh.workers.dev/cf-d1-sync")
    secret = os.environ.get("SYNC_SECRET", "").strip()
    if not secret:
        raise RuntimeError("Missing required SYNC_SECRET configuration")
    stmts = []
    for p in pins:
        stmts.append({
            "sql": """INSERT INTO pin_history
              (telegram_user_id, group_id, group_name, name, username, lat, lon, map_link, pinned_at, event_at, region, dealer, province, district, commune, geo_checked, leg_km, window_start, window_end)
              SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,0.01,?,?
              WHERE NOT EXISTS (SELECT 1 FROM pin_history WHERE group_id = ? AND telegram_user_id = ? AND pinned_at = ? AND lat = ? AND lon = ?)""",
            "params": [
                p["telegram_user_id"], p["group_id"], p["group_name"], p["name"], p["username"],
                p["lat"], p["lon"], p["map_link"], p["pinned_at"], p["event_at"],
                p["region"], p["dealer"], p["province"], p["district"], p["commune"],
                p["window_start"], p["window_end"],
                p["group_id"], p["telegram_user_id"], p["pinned_at"], p["lat"], p["lon"],
            ],
        })
    for r in reports:
        stmts.append({
            "sql": """INSERT INTO sale_photo_reports
              (telegram_user_id, group_id, group_name, name, username, caption, telegram_message_id, submitted_at, window_start, window_end)
              SELECT ?,?,?,?,?,?,?,?,?,?
              WHERE NOT EXISTS (SELECT 1 FROM sale_photo_reports WHERE group_id = ? AND telegram_user_id = ? AND telegram_message_id = ?)""",
            "params": [
                r["telegram_user_id"], r["group_id"], r["group_name"], r["name"], r["username"],
                r["caption"], r["telegram_message_id"], r["submitted_at"], r["window_start"], r["window_end"],
                r["group_id"], r["telegram_user_id"], r["telegram_message_id"],
            ],
        })

    for reason in reasons or []:
        stmts.append(reason)

    pushed = 0
    rows_written = 0
    for i in range(0, len(stmts), 40):
        chunk = stmts[i : i + 40]
        req = urllib.request.Request(
            url,
            data=json.dumps({"statements": chunk}).encode("utf-8"),
            method="POST",
            headers={"X-Sync-Secret": secret, "User-Agent": "curl/8.0", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                result = json.load(resp)
        except urllib.error.HTTPError as error:
            if error.code in (429, 500, 502, 503, 504):
                raise RuntimeError("Recovery write deferred by D1 or upstream availability") from None
            raise RuntimeError(f"Recovery endpoint rejected the request (HTTP {error.code})") from None
        if not result.get("ok") or result.get("executed") != len(chunk) or "rows_written" not in result:
            raise RuntimeError("Recovery endpoint did not confirm the complete batch")
        pushed += len(chunk)
        rows_written += int(result.get("rows_written", 0))
        if rows_written >= max_rows_written and i + len(chunk) < len(stmts):
            raise RuntimeError("Recovery write budget reached; remaining history will be retried")
    return pushed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--window", action="append", help="YYYY-MM-DD,HH:MM,HH:MM", default=[])
    ap.add_argument("--yesterday", action="store_true", help="Recover full yesterday (00:00-23:59 ICT)")
    ap.add_argument("--lookback-days", type=int, default=1, choices=range(1, 8))
    ap.add_argument("--max-rows-written", type=int, default=20000)
    ap.add_argument("--push-only", default="", help="Path to saved JSON to push to D1 without re-scraping")
    args = ap.parse_args()
    required = ["SYNC_SECRET"]
    if not args.push_only:
        required += ["TELETHON_API_ID", "TELETHON_API_HASH", "TELETHON_STRING_SESSION"]
    missing = [key for key in required if not os.environ.get(key, "").strip()]
    if missing:
        print("Missing required configuration: " + ", ".join(missing), file=sys.stderr)
        return 2
    if not args.push_only and not os.environ["TELETHON_API_ID"].isdigit():
        print("TELETHON_API_ID must be a numeric application ID", file=sys.stderr)
        return 2
    if args.max_rows_written < 1:
        print("Recovery write budget must be positive", file=sys.stderr)
        return 2

    out_dir = ROOT / "private-data"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "recovered_latest.json"
    if args.push_only:
        data = json.loads(Path(args.push_only).read_text(encoding="utf-8"))
        pins, reports, reasons = data["pins"], data["reports"], data.get("reasons", [])
        print(f"Loaded {len(pins)} pins, {len(reports)} reports from {args.push_only}")
    else:
        wins = []
        if args.yesterday and not args.window:
            yday = (datetime.now(ICT) - timedelta(days=1)).strftime("%Y-%m-%d")
            wins.append((yday, "00:00", "23:59"))
        for w in args.window:
            parts = w.split(",")
            wins.append((parts[0], parts[1], parts[2]))
        if not wins:
            yday = (datetime.now(ICT) - timedelta(days=1)).strftime("%Y-%m-%d")
            wins.append((yday, "00:00", "23:59"))
        if args.lookback_days > 1 and not args.window:
            wins = [((datetime.now(ICT) - timedelta(days=day)).strftime("%Y-%m-%d"), "00:00", "23:59")
                    for day in range(args.lookback_days, 0, -1)]
        pins, reports, reasons = asyncio.run(scrape_history(wins))
        out_file.write_text(json.dumps({"pins": pins, "reports": reports, "reasons": reasons}, ensure_ascii=False), encoding="utf-8")
        print(f"SAVED {len(pins)} pins + {len(reports)} reports to {out_file}")

    try:
        n = push_to_d1(pins, reports, reasons, args.max_rows_written)
        print(f"PUSHED {n} statements to Cloudflare D1 successfully!")
    except Exception as e:
        print(f"Recovery incomplete: {e}", file=sys.stderr)
        print(f"Recovery snapshot retained locally in {out_file}. Rerun the same window after D1 accepts writes.")
        return 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print(f"Recovery failed ({type(error).__name__}). Review credentials, permissions and the selected window.", file=sys.stderr)
        sys.exit(1)
