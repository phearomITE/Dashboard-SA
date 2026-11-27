from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta
from io import BytesIO
import re

from openpyxl import Workbook
from openpyxl.formatting.rule import DataBarRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from sqlalchemy import func

from app.data.controllers import group_code_from_name, region_from_group
from app.database.models import PinHistory, SAList, SalePhotoReport
from app.services.map_geography import administrative_area
from app.services.outlet_form import report_details
from app.services.time_service import local_now

PERFORMANCE_PRODUCTS: tuple[str, ...] = (
    "Cambodia Cola 250ml",
    "Cambodia Cola 330ml",
    "Cambodia Cola 330ml(Zero Sugar)",
    "Cambodia Energy",
    "Cambodia Sport Drink 500ml",
    "Water 1.5L",
    "Water 500ml",
    "Water 350ml",
    "Exprez Can Melon",
    "Exprez Can Strawberry",
    "Exprez PET 300ml",
    "Ize PET 300ml",
    "Ize PET 500ml",
    "Ize PET 1.5L",
    "Ize Can 250ml",
    "Ize Can 330ml",
    "Wurkz Ice",
    "Dazz Sugar Free",
    "Wurkz",
    "Dazz",
    "CBC Can",
    "CBL Can",
    "CBB Can",
    "CBC 4.4",
)

_PRODUCT_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("Cambodia Cola 330ml(Zero Sugar)", re.compile(r"c[\s\-]*cola.*330.*zero|cola.*zero\s*sugar", re.I)),
    ("Cambodia Cola 250ml", re.compile(r"c[\s\-]*cola.*250", re.I)),
    ("Cambodia Cola 330ml", re.compile(r"c[\s\-]*cola.*330", re.I)),
    ("Cambodia Energy", re.compile(r"c[\s\-]*energy.*250|cambodia\s*energy", re.I)),
    ("Cambodia Sport Drink 500ml", re.compile(r"(?:c[\s\-]*)?sp(?:or|ro)t.*500", re.I)),
    ("Water 1.5L", re.compile(r"water.*1[.,]5\s*l", re.I)),
    ("Water 500ml", re.compile(r"water.*500", re.I)),
    ("Water 350ml", re.compile(r"water.*350", re.I)),
    ("Exprez Can Melon", re.compile(r"exprez.*melon", re.I)),
    ("Exprez Can Strawberry", re.compile(r"exprez.*straw", re.I)),
    ("Exprez PET 300ml", re.compile(r"exprez.*pet.*300|exprez.*300", re.I)),
    ("Ize PET 300ml", re.compile(r"ize.*pet.*300", re.I)),
    ("Ize PET 500ml", re.compile(r"ize.*pet.*500", re.I)),
    ("Ize PET 1.5L", re.compile(r"ize.*pet.*1[.,]5", re.I)),
    ("Ize Can 250ml", re.compile(r"ize.*can.*250", re.I)),
    ("Ize Can 330ml", re.compile(r"ize.*can.*330", re.I)),
    ("Wurkz Ice", re.compile(r"wurkz\s*ice", re.I)),
    ("Dazz Sugar Free", re.compile(r"dazz.*sugar\s*free", re.I)),
    ("Wurkz", re.compile(r"wurkz.*250|\bwurkz\b", re.I)),
    ("Dazz", re.compile(r"dazz.*250|\bdazz\b", re.I)),
    ("CBC 4.4", re.compile(r"cb[c]?\s*(?:can\s*)?4[.,]4", re.I)),
    ("CBL Can", re.compile(r"\bcbl\b.*330|\bcbl\s*can\b", re.I)),
    ("CBB Can", re.compile(r"\bcbb\b.*330|\bcbb\s*can\b", re.I)),
    ("CBC Can", re.compile(r"\bcb[c]?\s*can\s*330\b|\bcbc\s*can\b", re.I)),
)

_QTY_RE = re.compile(r"(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)")
_REGION_ORDER = {f"R{i}": i for i in range(1, 9)}


def extract_product_quantities(caption: str | None) -> dict[str, float]:
    """Parse carton quantities per canonical Performance Product from a Telegram sale form caption."""
    if not caption:
        return {}
    out: dict[str, float] = {}
    for raw_line in caption.splitlines():
        line = raw_line.strip()
        if ":" not in line:
            continue
        label, value = line.split(":", 1)
        val_clean = value.strip()
        if not val_clean:
            continue
        m = _QTY_RE.search(val_clean)
        if not m:
            continue
        try:
            qty = float(m.group(1))
        except ValueError:
            continue
        if qty <= 0:
            continue
        # Normalize integer values cleanly
        qty = int(qty) if qty.is_integer() else round(qty, 2)
        for prod_name, pat in _PRODUCT_PATTERNS:
            if pat.search(label):
                out[prod_name] = out.get(prod_name, 0) + qty
                break
    return out


def _clean_num(val: float) -> int | float:
    r = round(float(val or 0.0), 2)
    return int(r) if r.is_integer() else r


def _normalize_sales_type(raw: str | None) -> str:
    s = (raw or "").strip().upper().replace(" ", "")
    if not s:
        return "RT"
    if s in ("RT", "R/T", "RETAIL"):
        return "RT"
    if s in ("WS", "W/S", "WHOLESALE"):
        return "WS"
    return (raw or "").strip()


def product_report_data(db, from_date: date | None = None, to_date: date | None = None) -> dict:
    """Build Performance Product data: Daily Report Count Outlet & Daily Report By Commune."""
    now = local_now()
    start_day = from_date or to_date or now.date()
    end_day = to_date or from_date or now.date()
    if end_day < start_day:
        start_day, end_day = end_day, start_day
    start_dt = datetime.combine(start_day, time.min)
    end_dt = datetime.combine(end_day + timedelta(days=1), time.min)

    # 1. Roster lookup by telegram_user_id
    roster_by_tid: dict[int, dict] = {}
    for r in (
        db.query(
            SAList.telegram_user_id,
            SAList.employee_id,
            SAList.name,
            SAList.region,
            SAList.dealer,
        )
        .filter(SAList.is_deleted == 0, SAList.is_active == 1)
        .all()
    ):
        if r.telegram_user_id and int(r.telegram_user_id) > 0:
            roster_by_tid[int(r.telegram_user_id)] = {
                "employee_id": (r.employee_id or "").strip(),
                "name": (r.name or "").strip(),
                "region": (r.region or "").strip().upper(),
                "dealer": (r.dealer or "").strip().upper(),
            }

    # 2. Load PinHistory in date range for matching Province / District / Commune
    pin_stamp = func.coalesce(PinHistory.event_at, PinHistory.pinned_at)
    pins_by_user_day: dict[tuple[int, str], list[tuple[datetime, str, str, str]]] = defaultdict(list)
    for p in (
        db.query(
            PinHistory.telegram_user_id,
            pin_stamp.label("ts"),
            PinHistory.province,
            PinHistory.district,
            PinHistory.commune,
        )
        .filter(PinHistory.group_id < 0, pin_stamp >= start_dt, pin_stamp < end_dt)
        .order_by(pin_stamp.asc())
        .all()
    ):
        tid = int(p.telegram_user_id or 0)
        if tid > 0 and p.ts:
            pins_by_user_day[(tid, p.ts.strftime("%Y-%m-%d"))].append(
                (p.ts, (p.province or "").strip(), (p.district or "").strip(), (p.commune or "").strip())
            )

    def _resolve_geo(tid: int, day_iso: str, ts: datetime | None, rlat: float | None, rlon: float | None) -> tuple[str, str, str]:
        candidates = pins_by_user_day.get((tid, day_iso))
        if candidates and ts:
            best = min(candidates, key=lambda item: abs((item[0] - ts).total_seconds()))
            if best[1] or best[2] or best[3]:
                return best[1], best[2], best[3]
        if rlat is not None and rlon is not None:
            area = administrative_area(float(rlat), float(rlon))
            if area:
                return (area[0] or "", area[1] or "", area[2] or "")
        if candidates:
            for item in candidates:
                if item[1] or item[2] or item[3]:
                    return item[1], item[2], item[3]
        return "", "", ""

    # 3. Load SalePhotoReport rows in range
    reports = (
        db.query(
            SalePhotoReport.id,
            SalePhotoReport.telegram_user_id,
            SalePhotoReport.group_id,
            SalePhotoReport.group_name,
            SalePhotoReport.name,
            SalePhotoReport.caption,
            SalePhotoReport.media_group_id,
            SalePhotoReport.reply_lat,
            SalePhotoReport.reply_lon,
            SalePhotoReport.submitted_at,
        )
        .filter(
            SalePhotoReport.group_id < 0,
            SalePhotoReport.submitted_at >= start_dt,
            SalePhotoReport.submitted_at < end_dt,
        )
        .order_by(SalePhotoReport.submitted_at.asc(), SalePhotoReport.id.asc())
        .all()
    )

    # Deduplicate album photos / identical duplicate captions while keeping separate reports distinct
    seen_submissions: set[tuple] = set()
    outlet_buckets: dict[tuple, dict] = {}
    commune_buckets: dict[tuple, dict] = {}

    for rep in reports:
        qty_map = extract_product_quantities(rep.caption)
        if not qty_map:
            continue
        tid = int(rep.telegram_user_id or 0)
        gid = int(rep.group_id or 0)
        ts = rep.submitted_at
        day_iso = ts.strftime("%Y-%m-%d") if ts else start_day.isoformat()

        if rep.media_group_id:
            sub_key = ("mg", tid, gid, str(rep.media_group_id))
        else:
            minute_bucket = ts.strftime("%Y%m%d%H%M") if ts else str(rep.id)
            sub_key = ("cap", tid, gid, minute_bucket, (rep.caption or "").strip()[:160])
        if sub_key in seen_submissions:
            continue
        seen_submissions.add(sub_key)

        total_cartons = sum(qty_map.values())
        if total_cartons <= 0:
            continue
        # Business rule: Purchase Outlet = total_cartons / 2 (1 carton = 0.5, 2 cartons = 1, 4 cartons = 2)
        purchase_outlet = total_cartons / 2.0

        details = report_details(rep.caption)
        roster_info = roster_by_tid.get(tid, {})
        code = group_code_from_name(rep.group_name)
        reg = (roster_info.get("region") or region_from_group(rep.group_name) or (code.split("-")[0] if code else "")).strip().upper()
        dlr = (roster_info.get("dealer") or (details.get("dealer") or "").strip().upper() or (code.split("-", 1)[1] if code and "-" in code else "")).strip().upper()
        sa_name = roster_info.get("name") or (rep.name or "").strip() or str(tid)
        sa_id = roster_info.get("employee_id") or (details.get("id") or details.get("employee id") or "").strip()
        sales_type = _normalize_sales_type(details.get("outlet type"))
        prov, dist, comm = _resolve_geo(tid, day_iso, ts, rep.reply_lat, rep.reply_lon)

        # Table 1 bucket: Daily Report Count Outlet
        o_key = (reg, dlr, tid, sa_name, sa_id, day_iso, sales_type, dist, comm)
        ob = outlet_buckets.get(o_key)
        if ob is None:
            ob = {
                "region": reg,
                "dealer": dlr,
                "telegram_id": str(tid) if tid > 0 else "",
                "sa_name": sa_name,
                "sa_id": sa_id,
                "selling_date": day_iso,
                "sales_type": sales_type,
                "province": prov,
                "district": dist,
                "commune": comm,
                "purchase_outlet": 0.0,
                "products": {p: 0 for p in PERFORMANCE_PRODUCTS},
                "total": 0,
            }
            outlet_buckets[o_key] = ob
        ob["purchase_outlet"] += purchase_outlet
        for p_name, q in qty_map.items():
            ob["products"][p_name] += q
        ob["total"] += total_cartons

        # Table 2 bucket: Daily Report By Commune
        c_key = (reg, dlr, prov, dist, comm, day_iso)
        cb = commune_buckets.get(c_key)
        if cb is None:
            cb = {
                "region": reg,
                "dealer": dlr,
                "province": prov,
                "district": dist,
                "commune": comm,
                "selling_date": day_iso,
                "purchase_outlet": 0.0,
                "products": {p: 0 for p in PERFORMANCE_PRODUCTS},
                "total": 0,
            }
            commune_buckets[c_key] = cb
        cb["purchase_outlet"] += purchase_outlet
        for p_name, q in qty_map.items():
            cb["products"][p_name] += q
        cb["total"] += total_cartons

    # Finalize sorted rows & Grand Totals
    count_outlets = sorted(
        outlet_buckets.values(),
        key=lambda r: (
            _REGION_ORDER.get(r["region"], 99),
            r["dealer"],
            r["sa_name"].lower(),
            r["selling_date"],
            r["district"],
            r["commune"],
        ),
    )
    for idx, row in enumerate(count_outlets, start=1):
        row["no"] = idx
        row["purchase_outlet"] = _clean_num(row["purchase_outlet"])
        row["total"] = _clean_num(row["total"])
        row["products"] = {p: _clean_num(row["products"][p]) for p in PERFORMANCE_PRODUCTS}

    by_commune = sorted(
        commune_buckets.values(),
        key=lambda r: (
            _REGION_ORDER.get(r["region"], 99),
            r["dealer"],
            r["province"],
            r["district"],
            r["commune"],
            r["selling_date"],
        ),
    )
    for idx, row in enumerate(by_commune, start=1):
        row["no"] = idx
        row["purchase_outlet"] = _clean_num(row["purchase_outlet"])
        row["total"] = _clean_num(row["total"])
        row["products"] = {p: _clean_num(row["products"][p]) for p in PERFORMANCE_PRODUCTS}

    def _sum_total(rows: list[dict]) -> dict:
        prods = {p: _clean_num(sum(r["products"][p] for r in rows)) for p in PERFORMANCE_PRODUCTS}
        return {
            "purchase_outlet": _clean_num(sum(float(r["purchase_outlet"]) for r in rows)),
            "products": prods,
            "total": _clean_num(sum(float(r["total"]) for r in rows)),
        }

    return {
        "now": now.isoformat(),
        "from_date": start_day.isoformat(),
        "to_date": end_day.isoformat(),
        "total_communes_cambodia": 1651,
        "products": list(PERFORMANCE_PRODUCTS),
        "count_outlets": count_outlets,
        "count_outlets_total": _sum_total(count_outlets),
        "by_commune": by_commune,
        "by_commune_total": _sum_total(by_commune),
    }


def build_product_report_workbook(data: dict) -> bytes:
    """Export Performance Product to a 2-sheet Excel workbook: Daily Report Count Outlet & Daily Report By Commune."""
    wb = Workbook()
    ws_outlet = wb.active
    ws_outlet.title = "Daily Report Count Outlet"
    ws_commune = wb.create_sheet(title="Daily Report By Commune")

    products = data["products"]
    header_fill = PatternFill("solid", fgColor="14532D")
    lead_fill = PatternFill("solid", fgColor="F8FAFC")
    total_fill = PatternFill("solid", fgColor="E2E8F0")
    white_bold = Font(bold=True, color="FFFFFF", size=9.5)
    dark_bold = Font(bold=True, color="0F172A", size=9.5)
    value_font = Font(bold=True, color="0F172A", size=9.5)
    zero_font = Font(bold=False, color="94A3B8", size=9.5)
    title_font = Font(bold=True, color="14532D", size=12)
    thin = Side(style="thin", color="CBD5E1")
    med = Side(style="medium", color="64748B")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    total_border = Border(left=thin, right=thin, top=med, bottom=med)
    center = Alignment(horizontal="center", vertical="center", wrap_text=True)
    left = Alignment(horizontal="left", vertical="center")

    date_text = data["from_date"] if data["from_date"] == data["to_date"] else f"{data['from_date']} to {data['to_date']}"

    def _write_sheet(ws, title: str, lead_headers: list[str], rows: list[dict], total_row: dict, lead_fn, left_cols: set[int], subtitle_extra: str = "", total_commune_label: str = ""):
        ws.views.sheetView[0].showGridLines = True
        ws["A1"] = title
        ws["A2"] = f"Date: {date_text}" + (f"  |  {subtitle_extra}" if subtitle_extra else "")
        ws["A1"].font = title_font
        ws["A2"].font = dark_bold

        headers = [*lead_headers, "Purchase Outlet", *products, "Total"]
        lead_count = len(lead_headers)
        c_po = lead_count + 1
        c_prod_start = c_po + 1
        c_total = c_prod_start + len(products)

        h_row = 4
        ws.row_dimensions[h_row].height = 34
        for idx, h in enumerate(headers, start=1):
            cell = ws.cell(h_row, idx, h)
            cell.fill = header_fill
            cell.font = white_bold
            cell.alignment = center
            cell.border = border

        data_start = h_row + 1
        cur = data_start
        max_prod = 0.0
        max_po = 0.0
        max_tot = 0.0
        for item in rows:
            ws.row_dimensions[cur].height = 20
            vals = [*lead_fn(item), item["purchase_outlet"], *[item["products"].get(p, 0) for p in products], item["total"]]
            for c_idx, val in enumerate(vals, start=1):
                cell = ws.cell(cur, c_idx, val)
                cell.border = border
                if c_idx <= lead_count:
                    cell.fill = lead_fill
                    cell.font = dark_bold if c_idx in (1, 2, 3) else value_font
                    cell.alignment = left if c_idx in left_cols else center
                else:
                    cell.alignment = center
                    nv = float(val or 0)
                    cell.font = value_font if nv > 0 else zero_font
                    if c_idx == c_po and nv > max_po:
                        max_po = nv
                    elif c_idx == c_total and nv > max_tot:
                        max_tot = nv
                    elif c_prod_start <= c_idx < c_total and nv > max_prod:
                        max_prod = nv
            cur += 1

        data_end = cur - 1
        if data_end >= data_start:
            for sc, ec, mv in ((c_po, c_po, max_po), (c_prod_start, c_total - 1, max_prod), (c_total, c_total, max_tot)):
                if mv <= 0:
                    continue
                rule = DataBarRule(start_type="num", start_value=0, end_type="num", end_value=mv, color="EF4444", showValue=True, minLength=0, maxLength=100)
                ws.conditional_formatting.add(f"{get_column_letter(sc)}{data_start}:{get_column_letter(ec)}{data_end}", rule)

        ws.row_dimensions[cur].height = 22
        tot_lead = ["Grand Total", *["" for _ in range(lead_count - 1)]]
        if total_commune_label and lead_count >= 6:
            tot_lead[5] = total_commune_label
        tot_vals = [*tot_lead, total_row["purchase_outlet"], *[total_row["products"].get(p, 0) for p in products], total_row["total"]]
        for c_idx, val in enumerate(tot_vals, start=1):
            cell = ws.cell(cur, c_idx, val)
            cell.fill = total_fill
            cell.font = dark_bold
            cell.border = total_border
            cell.alignment = center

        for c_idx in range(1, c_total + 1):
            col_l = get_column_letter(c_idx)
            if c_idx == 1:
                ws.column_dimensions[col_l].width = 7
            elif c_idx in left_cols:
                ws.column_dimensions[col_l].width = 22
            elif c_idx <= lead_count:
                ws.column_dimensions[col_l].width = 13
            else:
                ws.column_dimensions[col_l].width = 14
        ws.freeze_panes = f"{get_column_letter(c_po)}{data_start}"

    _write_sheet(
        ws_outlet,
        "Daily Report Count Outlet",
        ["No", "Region", "Dealer", "SA TELEGRAM ID", "SA Name", "SA ID", "Selling Date", "Sales Type", "District", "Commune"],
        data["count_outlets"],
        data["count_outlets_total"],
        lambda r: [
            r["no"], r["region"], r["dealer"], r["telegram_id"], r["sa_name"], r["sa_id"],
            r["selling_date"], r["sales_type"], r["district"], r["commune"],
        ],
        {5, 9, 10},
        subtitle_extra="Purchase Outlet = Cartons / 2",
    )
    unique_communes = len({(r["province"], r["district"], r["commune"]) for r in data["by_commune"] if r.get("commune")})
    _write_sheet(
        ws_commune,
        "Daily Report By Commune",
        ["No", "Region", "Dealer", "Province", "District", "Commune", "Selling Date"],
        data["by_commune"],
        data["by_commune_total"],
        lambda r: [
            r["no"], r["region"], r["dealer"], r["province"], r["district"], r["commune"], r["selling_date"],
        ],
        {4, 5, 6},
        subtitle_extra=f"Communes: {unique_communes} / 1,651 in Cambodia",
        total_commune_label=f"{unique_communes} / 1,651",
    )

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
