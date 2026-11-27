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
from app.database.models import DealerLocation, PinHistory, SAList, SAUser, SalePhotoReport
from app.services.time_service import local_now

REPORT_DAILY_REGIONS: tuple[str, ...] = ("R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8")

REPORT_DAILY_DEALERS: tuple[tuple[str, str], ...] = (
    ("R1", "CA1"), ("R1", "CA2"), ("R1", "CA3"), ("R1", "CA4"), ("R1", "CA5"),
    ("R1", "CA6"), ("R1", "CA7"), ("R1", "CA8"), ("R1", "CA9"), ("R1", "PTM6"),
    ("R2", "BTI6"), ("R2", "CPH2"), ("R2", "KDL1"), ("R2", "KHT3"), ("R2", "KRV5"),
    ("R2", "KSV5"), ("R2", "KTB1"), ("R2", "PKB4"), ("R2", "PMR5"), ("R2", "SVA7"),
    ("R2", "SVR4"), ("R2", "TAK2"),
    ("R3", "CUK7"), ("R3", "KKG3"), ("R3", "KPS7"), ("R3", "KPT2"), ("R3", "KSM1"),
    ("R3", "KSP3"), ("R3", "KTR4"), ("R3", "PNP6"), ("R3", "SRA5"), ("R3", "TPG2"),
    ("R4", "BTB1"), ("R4", "BVL6"), ("R4", "KCG4"), ("R4", "KTL6"), ("R4", "MRS5"),
    ("R4", "PLN4"), ("R4", "PUS5"), ("R4", "VVG1"),
    ("R5", "BMC2"), ("R5", "CHK6"), ("R5", "KRG7"), ("R5", "KTH2"), ("R5", "KTM8"),
    ("R5", "PPR8"), ("R5", "PPT3"), ("R5", "PUK7"), ("R5", "SRP1"),
    ("R6", "BTY8"), ("R6", "KCM1"), ("R6", "MMT3"), ("R6", "STT4"), ("R6", "TKM2"),
    ("R7", "BKE7"), ("R7", "KRT1"), ("R7", "KSA5"), ("R7", "MDK2"), ("R7", "RTK4"),
    ("R7", "SNL6"), ("R7", "STR3"),
    ("R8", "AVG4"), ("R8", "CKS1"), ("R8", "PVH3"), ("R8", "SMR5"),
)

REPORT_DAILY_SKUS: tuple[str, ...] = (
    "C COLA CAN 250ML",
    "C COLA CAN 330ML",
    "C COLA CAN 330ML (Zero Sugar)",
    "C ENERGY DRINK CAN 250ML",
    "C SPORT DRINK PET 500ML",
    "WATER PET 1.5L",
    "WATER PET 500ML",
    "WATER PET 350ML",
    "EXPREZ MELON CAN 330ML",
    "EXPREZ STRAWBERRY CAN 330ML",
    "EXPREZ PET 300ML",
    "IZE PET 300ML",
    "IZE PET 500ML",
    "IZE PET 1.5L",
    "IZE CAN 250ML",
    "IZE CAN 330ML",
    "WURKZ ICE CAN 250ML",
    "DAZZ SUGAR FREE CAN 250ML",
    "WURKZ CAN 250ML",
    "DAZZ CAN 250ML",
    "CB CAN 330ML",
    "CBL CAN 330ML",
    "CBB CAN 330ML",
    "CB CAN 4.4",
)


def _norm_label(text: str) -> str:
    cleaned = (text or "").replace("\xa0", " ").strip().lstrip(".-•*•· ")
    cleaned = re.sub(r"[^a-z0-9.()]+", " ", cleaned.lower())
    cleaned = re.sub(r"\b(\d+(?:\.\d+)?)\s*(ml|l)\b", r"\1\2", cleaned)
    cleaned = re.sub(r"\b(can|pet|water|sport|exprez|ize|wurkz|dazz|cbc|cb|cbl|cbb)(\d)", r"\1 \2", cleaned)
    return " ".join(cleaned.split())


_SKU_ALIAS_MAP: dict[str, str] = {_norm_label(sku): sku for sku in REPORT_DAILY_SKUS}
_SKU_ALIAS_MAP.update({
    _norm_label("C COLA CAN 330ML ZERO SUGAR"): "C COLA CAN 330ML (Zero Sugar)",
    _norm_label("C COLA ZERO CAN 330ML"): "C COLA CAN 330ML (Zero Sugar)",
    _norm_label("C ENRGY DRINK CAN 250ML"): "C ENERGY DRINK CAN 250ML",
    _norm_label("C ENERGY DRINK CAN1 250ML"): "C ENERGY DRINK CAN 250ML",
    _norm_label("CENERGY DRINK CAN 250ML"): "C ENERGY DRINK CAN 250ML",
    _norm_label("SPORT 500ML"): "C SPORT DRINK PET 500ML",
    _norm_label("C SPORT 500ML"): "C SPORT DRINK PET 500ML",
    _norm_label("C SPORT DRINK 500ML"): "C SPORT DRINK PET 500ML",
    _norm_label("SPORT DRINK PET 500ML"): "C SPORT DRINK PET 500ML",
    _norm_label("SPORT DRINK 500ML"): "C SPORT DRINK PET 500ML",
    _norm_label("WATERP ET 1.5L"): "WATER PET 1.5L",
    _norm_label("WATERPET 1.5L"): "WATER PET 1.5L",
    _norm_label("WATE PET 1.5L"): "WATER PET 1.5L",
    _norm_label("WATER 1.5L"): "WATER PET 1.5L",
    _norm_label("WATER 500ML"): "WATER PET 500ML",
    _norm_label("WATER 350ML"): "WATER PET 350ML",
    _norm_label("WURKZ CAN 250M"): "WURKZ CAN 250ML",
    _norm_label("CBC CAN"): "CB CAN 330ML",
    _norm_label("CBC CAN 330ML"): "CB CAN 330ML",
    _norm_label("CBC CAN 4.4 (330ml)"): "CB CAN 4.4",
    _norm_label("CBC CAN 4.4"): "CB CAN 4.4",
    _norm_label("CB CAN 4.4 (330ml)"): "CB CAN 4.4",
})

_NUM_RE = re.compile(r"(\d+(?:\.\d+)?)")


def extract_purchased_skus(caption: str | None) -> set[str]:
    """Return the set of template SKU names with a positive quantity in a Telegram caption."""
    purchased: set[str] = set()
    if not caption:
        return purchased
    for line in caption.splitlines():
        if ":" not in line and "：" not in line:
            continue
        sep = ":" if ":" in line else "："
        label, _, raw_qty = line.partition(sep)
        sku = _SKU_ALIAS_MAP.get(_norm_label(label))
        if not sku:
            continue
        qty_text = raw_qty.strip()
        if not qty_text:
            continue
        match = _NUM_RE.search(qty_text)
        if match and float(match.group(1)) > 0:
            purchased.add(sku)
    return purchased


def _position_bucket(raw: str | None) -> str:
    key = (raw or "SA").strip().lower().replace("_", " ").replace("-", " ")
    if "team leader" in key or "leader" in key:
        return "sa_leader"
    if "commando" in key or "cammondo" in key:
        return "commando"
    if "support ws" in key or "sa ws" in key or key == "ws":
        return "sa_ws"
    return "sa"


def _empty_bucket(region: str, dealer: str | None = None) -> dict:
    row = {
        "region": region,
        "total_all_sa": 0,
        "sa": 0,
        "sa_ws": 0,
        "commando": 0,
        "sa_leader": 0,
        "al": 0,
        "active": 0,
        "district": 0,
        "commune": 0,
        "outlets_visit": 0,
        "avg_outlets_visit": 0,
        "skus": {sku: 0 for sku in REPORT_DAILY_SKUS},
    }
    if dealer is not None:
        row["dealer"] = dealer
    return row


def daily_report_data(db, from_date: date | None = None, to_date: date | None = None) -> dict:
    """Build the Report Daily summary (by Region) and detail (by Dealer) matching report_SO_template."""
    now = local_now()
    start_day = from_date or to_date or now.date()
    end_day = to_date or from_date or now.date()
    if end_day < start_day:
        start_day, end_day = end_day, start_day
    start_dt = datetime.combine(start_day, time.min)
    end_dt = datetime.combine(end_day + timedelta(days=1), time.min)

    # 1. Roster members (Sales Team counts + fallback scope lookup + Individual SA roster)
    roster_rows = (
        db.query(
            SAList.id,
            SAList.employee_id,
            SAList.name,
            SAList.region,
            SAList.dealer,
            SAList.telegram_user_id,
            SAList.position,
        )
        .filter(SAList.is_deleted == 0, SAList.is_active == 1)
        .all()
    )
    roster_scope_by_tid: dict[int, tuple[str, str]] = {}
    sa_profiles: dict[str, dict] = {}
    sa_key_by_tid: dict[int, str] = {}

    dealer_keys: list[tuple[str, str]] = list(REPORT_DAILY_DEALERS)
    dealer_key_set = set(dealer_keys)
    for d in db.query(DealerLocation).all():
        key = ((d.region or "").strip().upper(), (d.dealer or "").strip().upper())
        if key[0] in REPORT_DAILY_REGIONS and key[1] and key not in dealer_key_set:
            dealer_keys.append(key)
            dealer_key_set.add(key)

    region_buckets = {r: _empty_bucket(r) for r in REPORT_DAILY_REGIONS}
    dealer_buckets = {k: _empty_bucket(k[0], k[1]) for k in dealer_keys}

    def _ensure_dealer(reg: str, dlr: str) -> tuple[str, str] | None:
        if reg not in region_buckets or not dlr:
            return None
        key = (reg, dlr)
        if key not in dealer_buckets:
            dealer_buckets[key] = _empty_bucket(reg, dlr)
            dealer_keys.append(key)
        return key

    for r in roster_rows:
        reg = (r.region or "").strip().upper()
        dlr = (r.dealer or "").strip().upper()
        tid_r = int(r.telegram_user_id or 0)
        if tid_r > 0 and reg in region_buckets:
            roster_scope_by_tid[tid_r] = (reg, dlr)
        bucket_key = _position_bucket(r.position)
        if reg in region_buckets:
            region_buckets[reg][bucket_key] += 1
        dkey = _ensure_dealer(reg, dlr)
        if dkey:
            dealer_buckets[dkey][bucket_key] += 1
        sa_k = f"tid:{tid_r}" if tid_r > 0 else f"roster:{r.id}"
        if sa_k not in sa_profiles:
            sa_profiles[sa_k] = {
                "key": sa_k,
                "telegram_id": str(tid_r) if tid_r > 0 else "",
                "employee_id": (r.employee_id or "").strip(),
                "name": (r.name or "").strip() or (str(tid_r) if tid_r > 0 else f"SA #{r.id}"),
                "region": reg,
                "dealer": dlr,
                "position": (r.position or "SA").strip(),
                "is_roster": True,
                "pins": 0,
                "skus": {sku: 0 for sku in REPORT_DAILY_SKUS},
            }
        if tid_r > 0:
            sa_key_by_tid[tid_r] = sa_k

    # 2. Annual Leave overlapping [start_dt, end_dt)
    al_users = (
        db.query(SAUser)
        .filter(
            SAUser.group_id < 0,
            SAUser.alert_paused_until.isnot(None),
            SAUser.alert_paused_until >= start_dt,
        )
        .all()
    )
    al_tids_region: dict[str, set[int]] = defaultdict(set)
    al_tids_dealer: dict[tuple[str, str], set[int]] = defaultdict(set)
    for u in al_users:
        p_start = u.alert_pause_start or u.updated_at or u.created_at
        if p_start and p_start >= end_dt:
            continue
        tid = int(u.telegram_user_id or 0)
        if tid <= 0:
            continue
        fallback = roster_scope_by_tid.get(tid, ("", ""))
        code = group_code_from_name(u.group_name)
        reg = (u.region or fallback[0] or region_from_group(u.group_name) or (code.split("-")[0] if code else "")).strip().upper()
        dlr = (u.dealer or fallback[1] or (code.split("-", 1)[1] if code and "-" in code else "")).strip().upper()
        if reg in region_buckets:
            al_tids_region[reg].add(tid)
        dkey = _ensure_dealer(reg, dlr)
        if dkey:
            al_tids_dealer[dkey].add(tid)

    # 3. Check-ins (PinHistory) -> Active SAs, Districts, Communes, # Outlets Visit (projected columns)
    stamp = func.coalesce(PinHistory.event_at, PinHistory.pinned_at)
    pins = (
        db.query(
            PinHistory.telegram_user_id,
            PinHistory.name,
            PinHistory.group_name,
            PinHistory.region,
            PinHistory.dealer,
            PinHistory.province,
            PinHistory.district,
            PinHistory.commune,
        )
        .filter(PinHistory.group_id < 0, stamp >= start_dt, stamp < end_dt)
        .all()
    )
    active_tids_region: dict[str, set[int]] = defaultdict(set)
    active_tids_dealer: dict[tuple[str, str], set[int]] = defaultdict(set)
    districts_region: dict[str, set[tuple[str, str]]] = defaultdict(set)
    districts_dealer: dict[tuple[str, str], set[tuple[str, str]]] = defaultdict(set)
    communes_region: dict[str, set[tuple[str, str, str]]] = defaultdict(set)
    communes_dealer: dict[tuple[str, str], set[tuple[str, str, str]]] = defaultdict(set)
    districts_sa: dict[str, set[tuple[str, str]]] = defaultdict(set)
    communes_sa: dict[str, set[tuple[str, str, str]]] = defaultdict(set)
    reported_outlets_sa: dict[str, set[tuple]] = defaultdict(set)
    manual_al_tids: set[int] = set()
    for _tids in al_tids_region.values():
        manual_al_tids.update(_tids)

    def _ensure_sa(tid_val: int, name_val: str | None, reg_val: str, dlr_val: str) -> str | None:
        if tid_val <= 0:
            return None
        sa_k = sa_key_by_tid.get(tid_val)
        if sa_k is None:
            sa_k = f"tid:{tid_val}"
            sa_key_by_tid[tid_val] = sa_k
            sa_profiles[sa_k] = {
                "key": sa_k,
                "telegram_id": str(tid_val),
                "employee_id": "",
                "name": (name_val or "").strip() or str(tid_val),
                "region": reg_val,
                "dealer": dlr_val,
                "position": "SA",
                "is_roster": False,
                "pins": 0,
                "skus": {sku: 0 for sku in REPORT_DAILY_SKUS},
            }
        return sa_k

    for p in pins:
        tid = int(p.telegram_user_id or 0)
        fallback = roster_scope_by_tid.get(tid, ("", ""))
        code = group_code_from_name(p.group_name)
        reg = (p.region or fallback[0] or region_from_group(p.group_name) or (code.split("-")[0] if code else "")).strip().upper()
        dlr = (p.dealer or fallback[1] or (code.split("-", 1)[1] if code and "-" in code else "")).strip().upper()
        prov = (p.province or "").strip()
        dist = (p.district or "").strip()
        comm = (p.commune or "").strip()
        if reg in region_buckets:
            region_buckets[reg]["outlets_visit"] += 1
            if tid > 0:
                active_tids_region[reg].add(tid)
            if dist:
                districts_region[reg].add((prov, dist))
            if comm:
                communes_region[reg].add((prov, dist, comm))
        dkey = _ensure_dealer(reg, dlr)
        if dkey:
            dealer_buckets[dkey]["outlets_visit"] += 1
            if tid > 0:
                active_tids_dealer[dkey].add(tid)
            if dist:
                districts_dealer[dkey].add((prov, dist))
            if comm:
                communes_dealer[dkey].add((prov, dist, comm))
        sa_k = _ensure_sa(tid, p.name, reg, dlr)
        if sa_k:
            sa_profiles[sa_k]["pins"] += 1
            if dist:
                districts_sa[sa_k].add((prov, dist))
            if comm:
                communes_sa[sa_k].add((prov, dist, comm))

    # 4. SalePhotoReport -> Execution Purchase outlet By SKU (projected columns, deduplicated per album / outlet)
    reports = (
        db.query(
            SalePhotoReport.id,
            SalePhotoReport.telegram_user_id,
            SalePhotoReport.name,
            SalePhotoReport.group_id,
            SalePhotoReport.group_name,
            SalePhotoReport.submitted_at,
            SalePhotoReport.media_group_id,
            SalePhotoReport.caption,
        )
        .filter(
            SalePhotoReport.group_id < 0,
            SalePhotoReport.submitted_at >= start_dt,
            SalePhotoReport.submitted_at < end_dt,
        )
        .order_by(SalePhotoReport.submitted_at.asc(), SalePhotoReport.id.asc())
        .all()
    )
    from app.services.outlet_form import report_details
    seen_outlet_skus: dict[tuple, set[str]] = defaultdict(set)
    reported_outlets_region: dict[str, set[tuple]] = defaultdict(set)
    reported_outlets_dealer: dict[tuple[str, str], set[tuple]] = defaultdict(set)
    for rep in reports:
        tid = int(rep.telegram_user_id or 0)
        fallback = roster_scope_by_tid.get(tid, ("", ""))
        code = group_code_from_name(rep.group_name)
        reg = (fallback[0] or region_from_group(rep.group_name) or (code.split("-")[0] if code else "")).strip().upper()
        dlr = (fallback[1] or (code.split("-", 1)[1] if code and "-" in code else "")).strip().upper()
        day_str = rep.submitted_at.strftime("%Y%m%d") if rep.submitted_at else ""
        outlet_name = " ".join((report_details(rep.caption).get("outlet name") or "").strip().lower().split())
        if outlet_name:
            # 1 outlet = count 1 per SKU availability even if multiple photos or multiple cartons (e.g. 5 Ctns)
            dedup_key = ("outlet", tid, int(rep.group_id or 0), day_str, outlet_name)
        elif rep.media_group_id:
            dedup_key = ("mg", tid, int(rep.group_id or 0), str(rep.media_group_id))
        else:
            ts = rep.submitted_at
            minute_bucket = ts.strftime("%Y%m%d%H%M") if ts else str(rep.id)
            dedup_key = ("cap", tid, int(rep.group_id or 0), minute_bucket, (rep.caption or "").strip()[:120])

        skus = extract_purchased_skus(rep.caption)
        sa_k = _ensure_sa(tid, rep.name, reg, dlr) if (outlet_name or skus) else None
        if outlet_name or skus:
            if reg in region_buckets:
                reported_outlets_region[reg].add(dedup_key)
                if tid > 0:
                    active_tids_region[reg].add(tid)
            dkey = _ensure_dealer(reg, dlr)
            if dkey:
                reported_outlets_dealer[dkey].add(dedup_key)
                if tid > 0:
                    active_tids_dealer[dkey].add(tid)
            if sa_k:
                reported_outlets_sa[sa_k].add(dedup_key)
        if not skus:
            continue
        new_skus = skus - seen_outlet_skus[dedup_key]
        if not new_skus:
            continue
        seen_outlet_skus[dedup_key].update(new_skus)
        if reg in region_buckets:
            for sku in new_skus:
                region_buckets[reg]["skus"][sku] += 1
        dkey = _ensure_dealer(reg, dlr)
        if dkey:
            for sku in new_skus:
                dealer_buckets[dkey]["skus"][sku] += 1
        if sa_k:
            for sku in new_skus:
                sa_profiles[sa_k]["skus"][sku] += 1

    # Auto-AL activates at 16:00 PM local time for today (and always for past dates)
    auto_al = (end_day < now.date()) or (end_day == now.date() and now.hour >= 16)

    # Finalize region rows & totals
    regions_out = []
    all_districts: set[tuple[str, str]] = set()
    all_communes: set[tuple[str, str, str]] = set()
    all_active: set[int] = set()
    all_al: set[int] = set()
    for reg in REPORT_DAILY_REGIONS:
        row = region_buckets[reg]
        row["total_all_sa"] = row["sa"] + row["sa_ws"] + row["commando"] + row["sa_leader"]
        row["active"] = len(active_tids_region[reg])
        row["al"] = max(0, row["total_all_sa"] - row["active"]) if auto_al else len(al_tids_region[reg])
        row["district"] = len(districts_region[reg])
        row["commune"] = len(communes_region[reg])
        row["outlets_visit"] = max(row["outlets_visit"], len(reported_outlets_region[reg]))
        row["avg_outlets_visit"] = round(row["outlets_visit"] / row["active"]) if row["active"] > 0 else 0
        regions_out.append(row)
        all_districts.update(districts_region[reg])
        all_communes.update(communes_region[reg])
        all_active.update(active_tids_region[reg])
        all_al.update(al_tids_region[reg])

    regions_total = _empty_bucket("Grand Total")
    for row in regions_out:
        for field in ("total_all_sa", "sa", "sa_ws", "commando", "sa_leader", "outlets_visit"):
            regions_total[field] += row[field]
        for sku in REPORT_DAILY_SKUS:
            regions_total["skus"][sku] += row["skus"][sku]
    regions_total["active"] = len(all_active)
    regions_total["al"] = max(0, regions_total["total_all_sa"] - regions_total["active"]) if auto_al else len(all_al)
    regions_total["district"] = len(all_districts)
    regions_total["commune"] = len(all_communes)
    regions_total["avg_outlets_visit"] = sum(int(round(r["avg_outlets_visit"])) for r in regions_out)

    # Finalize dealer rows & totals
    dealer_keys.sort(key=lambda k: (REPORT_DAILY_REGIONS.index(k[0]) if k[0] in REPORT_DAILY_REGIONS else 99, k[1]))
    dealers_out = []
    for dkey in dealer_keys:
        row = dealer_buckets[dkey]
        row["total_all_sa"] = row["sa"] + row["sa_ws"] + row["commando"] + row["sa_leader"]
        row["active"] = len(active_tids_dealer[dkey])
        row["al"] = max(0, row["total_all_sa"] - row["active"]) if auto_al else len(al_tids_dealer[dkey])
        row["district"] = len(districts_dealer[dkey])
        row["commune"] = len(communes_dealer[dkey])
        row["outlets_visit"] = max(row["outlets_visit"], len(reported_outlets_dealer[dkey]))
        row["avg_outlets_visit"] = round(row["outlets_visit"] / row["active"]) if row["active"] > 0 else 0
        dealers_out.append(row)

    dealers_total = _empty_bucket("Grand Total", "")
    for row in dealers_out:
        for field in ("total_all_sa", "sa", "sa_ws", "commando", "sa_leader", "outlets_visit"):
            dealers_total[field] += row[field]
        for sku in REPORT_DAILY_SKUS:
            dealers_total["skus"][sku] += row["skus"][sku]
    dealers_total["active"] = len(all_active)
    dealers_total["al"] = max(0, dealers_total["total_all_sa"] - dealers_total["active"]) if auto_al else len(all_al)
    dealers_total["district"] = len(all_districts)
    dealers_total["commune"] = len(all_communes)
    dealers_total["avg_outlets_visit"] = sum(int(round(r["avg_outlets_visit"])) for r in dealers_out)

    # Finalize Performance By Individual SA (ALL roster SAs + any extra active SAs)
    individuals_out = []
    for sa_k, prof in sa_profiles.items():
        visits = max(int(prof["pins"]), len(reported_outlets_sa[sa_k]))
        tid_int = int(prof["telegram_id"]) if prof["telegram_id"].isdigit() else 0
        if visits > 0:
            sa_status = "Active"
        elif auto_al or (tid_int > 0 and tid_int in manual_al_tids):
            sa_status = "AL"
        else:
            sa_status = "Inactive"
        total_sku = sum(prof["skus"].values())
        individuals_out.append({
            "key": sa_k,
            "telegram_id": prof["telegram_id"],
            "employee_id": prof["employee_id"],
            "name": prof["name"],
            "region": prof["region"],
            "dealer": prof["dealer"],
            "position": prof["position"],
            "status": sa_status,
            "district": len(districts_sa[sa_k]),
            "commune": len(communes_sa[sa_k]),
            "outlets_visit": visits,
            "total_sku": total_sku,
            "skus": prof["skus"],
        })

    individuals_out.sort(
        key=lambda r: (
            -r["outlets_visit"],
            -r["total_sku"],
            REPORT_DAILY_REGIONS.index(r["region"]) if r["region"] in REPORT_DAILY_REGIONS else 99,
            r["dealer"],
            r["name"].lower(),
        )
    )
    individuals_total = {
        "region": "Grand Total",
        "dealer": "",
        "employee_id": "",
        "name": f"{len(individuals_out)} SA",
        "position": "",
        "status": f"{sum(1 for r in individuals_out if r['status'] == 'Active')} Active",
        "sa_count": len(individuals_out),
        "active_count": sum(1 for r in individuals_out if r["status"] == "Active"),
        "al_count": sum(1 for r in individuals_out if r["status"] == "AL"),
        "district": len(all_districts),
        "commune": len(all_communes),
        "outlets_visit": sum(r["outlets_visit"] for r in individuals_out),
        "total_sku": sum(r["total_sku"] for r in individuals_out),
        "skus": {sku: sum(r["skus"][sku] for r in individuals_out) for sku in REPORT_DAILY_SKUS},
    }

    return {
        "now": now.isoformat(),
        "auto_al": auto_al,
        "from_date": start_day.isoformat(),
        "to_date": end_day.isoformat(),
        "dealer_count": len(dealers_out),
        "region_count": len(regions_out),
        "skus": list(REPORT_DAILY_SKUS),
        "regions": regions_out,
        "regions_total": regions_total,
        "dealers": dealers_out,
        "dealers_total": dealers_total,
        "individuals": individuals_out,
        "individuals_total": individuals_total,
    }


def build_daily_report_workbook(data: dict) -> bytes:
    """Export Report Daily to an Excel workbook with 3 sheets: By Region, By Dealer, and By Individual SA."""
    wb = Workbook()
    ws_region = wb.active
    ws_region.title = "By Region"
    ws_dealer = wb.create_sheet(title="By Dealer")
    ws_sa = wb.create_sheet(title="By Individual SA")

    skus = data["skus"]
    header_fill = PatternFill("solid", fgColor="14532D")
    sub_fill = PatternFill("solid", fgColor="DCFCE7")
    col_fill = PatternFill("solid", fgColor="F1F5F9")
    lead_fill = PatternFill("solid", fgColor="F8FAFC")
    total_fill = PatternFill("solid", fgColor="E2E8F0")
    white_bold = Font(bold=True, color="FFFFFF", size=10)
    green_bold = Font(bold=True, color="14532D", size=9.5)
    dark_bold = Font(bold=True, color="0F172A", size=9.5)
    value_font = Font(bold=True, color="0F172A", size=9.5)
    zero_font = Font(bold=False, color="94A3B8", size=9.5)
    title_font = Font(bold=True, color="14532D", size=12)
    thin = Side(style="thin", color="CBD5E1")
    med = Side(style="medium", color="64748B")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    total_border = Border(left=thin, right=thin, top=med, bottom=med)
    center = Alignment(horizontal="center", vertical="center", wrap_text=True)

    date_text = data["from_date"] if data["from_date"] == data["to_date"] else f"{data['from_date']} to {data['to_date']}"

    def populate_sheet(ws, title: str, rows: list[dict], total_row: dict, include_dealer: bool) -> None:
        ws.views.sheetView[0].showGridLines = True
        lead_cols = 2 if include_dealer else 1
        total_cols = lead_cols + 11 + len(skus)
        c_team = lead_cols + 1
        c_loc = c_team + 7
        c_visits = c_loc + 2
        c_avg = c_visits + 1
        c_sku = c_avg + 1

        ws.cell(1, 1, "Region: R1 to R8").font = dark_bold
        ws.cell(2, 1, f"Date: {date_text}").font = dark_bold
        ws.cell(3, 1, f"#Dealer: {data['dealer_count']}").font = dark_bold
        ws.cell(4, 1, title).font = title_font

        h1, h2, h3 = 5, 6, 7
        ws.row_dimensions[h1].height = 24
        ws.row_dimensions[h2].height = 20
        ws.row_dimensions[h3].height = 40

        ws.cell(h1, 1, "REGION")
        ws.merge_cells(start_row=h1, start_column=1, end_row=h3, end_column=1)
        if include_dealer:
            ws.cell(h1, 2, "DEALER")
            ws.merge_cells(start_row=h1, start_column=2, end_row=h3, end_column=2)

        ws.cell(h1, c_team, "Sales Team")
        ws.merge_cells(start_row=h1, start_column=c_team, end_row=h1, end_column=c_team + 6)
        ws.cell(h2, c_team, "Team Status")
        ws.merge_cells(start_row=h2, start_column=c_team, end_row=h2, end_column=c_team + 6)

        ws.cell(h1, c_loc, "Location")
        ws.merge_cells(start_row=h1, start_column=c_loc, end_row=h1, end_column=c_loc + 1)
        ws.cell(h2, c_loc, "Actual Visit Location")
        ws.merge_cells(start_row=h2, start_column=c_loc, end_row=h2, end_column=c_loc + 1)

        ws.cell(h1, c_visits, "# Outlets Visit\nBased on Report")
        ws.merge_cells(start_row=h1, start_column=c_visits, end_row=h3, end_column=c_visits)
        ws.cell(h1, c_avg, "Average #\nof Outlets Visit")
        ws.merge_cells(start_row=h1, start_column=c_avg, end_row=h3, end_column=c_avg)

        ws.cell(h1, c_sku, "Execution Purchase outlet By SKU")
        ws.merge_cells(start_row=h1, start_column=c_sku, end_row=h1, end_column=total_cols)
        ws.cell(h2, c_sku, "SKU Availability (1 per Outlet)")
        ws.merge_cells(start_row=h2, start_column=c_sku, end_row=h2, end_column=total_cols)

        sub_headers = ["Total All SA", "SA", "SA WS", "Commando", "SA Leader", "AL", "Active", "District", "Commune"]
        for offset, label in enumerate(sub_headers, start=c_team):
            ws.cell(h3, offset, label)
        for offset, sku in enumerate(skus, start=c_sku):
            ws.cell(h3, offset, sku)

        for r_idx in (h1, h2, h3):
            for c_idx in range(1, total_cols + 1):
                cell = ws.cell(r_idx, c_idx)
                is_tall_dark = c_idx <= lead_cols or c_idx in (c_visits, c_avg)
                if r_idx == h1 or is_tall_dark:
                    cell.fill = header_fill
                    cell.font = white_bold
                elif r_idx == h2:
                    cell.fill = sub_fill
                    cell.font = green_bold
                else:
                    cell.fill = col_fill
                    cell.font = dark_bold
                cell.alignment = center
                cell.border = border

        data_start = h3 + 1
        cur = data_start
        col_maxes: dict[int, float] = {c_idx: 0.0 for c_idx in range(c_team, total_cols + 1)}
        for item in rows:
            ws.row_dimensions[cur].height = 20
            lead_vals = [item["region"], item.get("dealer", "")] if include_dealer else [item["region"]]
            vals = [
                *lead_vals,
                item["total_all_sa"], item["sa"], item["sa_ws"], item["commando"], item["sa_leader"], item["al"], item["active"],
                item["district"], item["commune"], item["outlets_visit"], int(round(item["avg_outlets_visit"])),
                *[item["skus"].get(sku, 0) for sku in skus],
            ]
            for c_idx, val in enumerate(vals, start=1):
                cell = ws.cell(cur, c_idx, val)
                cell.border = border
                cell.alignment = center
                if c_idx <= lead_cols:
                    cell.fill = lead_fill
                    cell.font = dark_bold
                else:
                    num_val = float(val or 0)
                    if num_val > col_maxes[c_idx]:
                        col_maxes[c_idx] = num_val
                    cell.font = value_font if num_val > 0 else zero_font
            cur += 1

        data_end = cur - 1
        if data_end >= data_start:
            # Use shared group scales so identical values (e.g. 1 vs 1 across SKU columns)
            # always render with the exact same bar width, and all-zero groups stay clean white.
            groups = [
                (c_team, c_team + 6),       # Sales Team (Total All SA..Active)
                (c_loc, c_loc + 1),         # Location (District, Commune)
                (c_visits, c_visits),       # # Outlets Visit
                (c_avg, c_avg),             # Average # of Outlets Visit
                (c_sku, total_cols),        # All 24 SKU columns share one scale
            ]
            for start_c, end_c in groups:
                group_max = max((col_maxes[c] for c in range(start_c, end_c + 1)), default=0.0)
                if group_max <= 0:
                    continue
                rule = DataBarRule(
                    start_type="num",
                    start_value=0,
                    end_type="num",
                    end_value=group_max,
                    color="EF4444",
                    showValue=True,
                    minLength=0,
                    maxLength=100,
                )
                rng = f"{get_column_letter(start_c)}{data_start}:{get_column_letter(end_c)}{data_end}"
                ws.conditional_formatting.add(rng, rule)

        ws.row_dimensions[cur].height = 22
        tot_lead = ["Grand Total", ""] if include_dealer else ["Grand Total"]
        tot_vals = [
            *tot_lead,
            total_row["total_all_sa"], total_row["sa"], total_row["sa_ws"], total_row["commando"], total_row["sa_leader"],
            total_row["al"], total_row["active"], total_row["district"], total_row["commune"],
            total_row["outlets_visit"], int(round(total_row["avg_outlets_visit"])),
            *[total_row["skus"].get(sku, 0) for sku in skus],
        ]
        for c_idx, val in enumerate(tot_vals, start=1):
            cell = ws.cell(cur, c_idx, val)
            cell.fill = total_fill
            cell.font = dark_bold
            cell.border = total_border
            cell.alignment = center

        ws.column_dimensions["A"].width = 13
        if include_dealer:
            ws.column_dimensions["B"].width = 13
        for c_idx in range(c_team, c_sku):
            ws.column_dimensions[get_column_letter(c_idx)].width = 11.5
        for c_idx in range(c_sku, total_cols + 1):
            ws.column_dimensions[get_column_letter(c_idx)].width = 15.5
        ws.freeze_panes = f"{get_column_letter(c_team)}{data_start}"

    populate_sheet(ws_region, "Daily Sales Report", data["regions"], data["regions_total"], include_dealer=False)
    populate_sheet(ws_dealer, "Daily Sales Report by Dealer", data["dealers"], data["dealers_total"], include_dealer=True)

    # Sheet 3: Performance By Individual SA (ALL)
    def populate_individual_sheet(ws, rows: list[dict], total_row: dict):
        ws.views.sheetView[0].showGridLines = True
        date_text = data["from_date"] if data["from_date"] == data["to_date"] else f"{data['from_date']} to {data['to_date']}"
        ws["A1"] = "Region: R1 to R8"
        ws["A2"] = f"Date: {date_text}"
        ws["A3"] = f"#SA: {len(rows)}"
        ws["A4"] = "Performance By Individual SA (ALL)"
        for r_idx in (1, 2, 3):
            ws.cell(r_idx, 1).font = dark_bold
        ws["A4"].font = title_font

        lead_cols = 6  # REGION, DEALER, EMP ID, SA NAME, POSITION, STATUS
        c_loc = lead_cols + 1       # District, Commune (2 cols)
        c_visits = c_loc + 2        # # Outlets Visit
        c_tot_sku = c_visits + 1    # Total SKU
        c_sku = c_tot_sku + 1       # SKU columns
        total_cols = c_sku + len(skus) - 1

        h1, h2, h3 = 5, 6, 7
        ws.row_dimensions[h1].height = 24
        ws.row_dimensions[h2].height = 20
        ws.row_dimensions[h3].height = 38

        lead_headers = ["REGION", "DEALER", "EMP ID", "SA NAME", "POSITION", "STATUS"]
        for idx, lbl in enumerate(lead_headers, start=1):
            ws.cell(h1, idx, lbl)
            ws.merge_cells(start_row=h1, start_column=idx, end_row=h3, end_column=idx)

        ws.cell(h1, c_loc, "Location")
        ws.merge_cells(start_row=h1, start_column=c_loc, end_row=h1, end_column=c_loc + 1)
        ws.cell(h2, c_loc, "Actual Visit Location")
        ws.merge_cells(start_row=h2, start_column=c_loc, end_row=h2, end_column=c_loc + 1)
        ws.cell(h3, c_loc, "District")
        ws.cell(h3, c_loc + 1, "Commune")

        ws.cell(h1, c_visits, "# Outlets Visit")
        ws.merge_cells(start_row=h1, start_column=c_visits, end_row=h3, end_column=c_visits)
        ws.cell(h1, c_tot_sku, "Total SKU")
        ws.merge_cells(start_row=h1, start_column=c_tot_sku, end_row=h3, end_column=c_tot_sku)

        ws.cell(h1, c_sku, "Execution Purchase outlet By SKU")
        ws.merge_cells(start_row=h1, start_column=c_sku, end_row=h1, end_column=total_cols)
        ws.cell(h2, c_sku, "SKU Availability (1 per Outlet)")
        ws.merge_cells(start_row=h2, start_column=c_sku, end_row=h2, end_column=total_cols)
        for offset, sku in enumerate(skus, start=c_sku):
            ws.cell(h3, offset, sku)

        for r_idx in (h1, h2, h3):
            for c_idx in range(1, total_cols + 1):
                cell = ws.cell(r_idx, c_idx)
                is_tall_dark = c_idx <= lead_cols or c_idx in (c_visits, c_tot_sku)
                if r_idx == h1 or is_tall_dark:
                    cell.fill = header_fill
                    cell.font = white_bold
                elif r_idx == h2:
                    cell.fill = sub_fill
                    cell.font = green_bold
                else:
                    cell.fill = col_fill
                    cell.font = dark_bold
                cell.alignment = center
                cell.border = border

        left_align = Alignment(horizontal="left", vertical="center", wrap_text=False)
        red_bold = Font(bold=True, color="DC2626", size=9.5)
        ok_green_bold = Font(bold=True, color="008445", size=9.5)

        data_start = h3 + 1
        cur = data_start
        col_maxes: dict[int, float] = {c_idx: 0.0 for c_idx in range(c_loc, total_cols + 1)}
        for item in rows:
            ws.row_dimensions[cur].height = 20
            vals = [
                item["region"], item["dealer"], item["employee_id"] or "—", item["name"], item["position"], item["status"],
                item["district"], item["commune"], item["outlets_visit"], item["total_sku"],
                *[item["skus"].get(sku, 0) for sku in skus],
            ]
            for c_idx, val in enumerate(vals, start=1):
                cell = ws.cell(cur, c_idx, val)
                cell.border = border
                if c_idx <= lead_cols:
                    cell.fill = lead_fill
                    cell.font = dark_bold if c_idx in (1, 2, 4) else value_font
                    cell.alignment = left_align if c_idx == 4 else center
                else:
                    cell.alignment = center
                    num_val = float(val or 0)
                    if num_val > col_maxes[c_idx]:
                        col_maxes[c_idx] = num_val
                    if c_idx == c_visits:
                        cell.font = ok_green_bold if num_val >= 18 else red_bold
                    else:
                        cell.font = value_font if num_val > 0 else zero_font
            cur += 1

        data_end = cur - 1
        if data_end >= data_start:
            for start_c, end_c in ((c_loc, c_loc + 1), (c_visits, c_visits), (c_tot_sku, c_tot_sku), (c_sku, total_cols)):
                group_max = max((col_maxes[c] for c in range(start_c, end_c + 1)), default=0.0)
                if group_max <= 0:
                    continue
                rule = DataBarRule(
                    start_type="num", start_value=0, end_type="num", end_value=group_max,
                    color="EF4444", showValue=True, minLength=0, maxLength=100,
                )
                ws.conditional_formatting.add(f"{get_column_letter(start_c)}{data_start}:{get_column_letter(end_c)}{data_end}", rule)

        ws.row_dimensions[cur].height = 22
        tot_vals = [
            "Grand Total", "", "", total_row.get("name", f"{len(rows)} SA"), "", total_row.get("status", ""),
            total_row["district"], total_row["commune"], total_row["outlets_visit"], total_row["total_sku"],
            *[total_row["skus"].get(sku, 0) for sku in skus],
        ]
        for c_idx, val in enumerate(tot_vals, start=1):
            cell = ws.cell(cur, c_idx, val)
            cell.fill = total_fill
            cell.font = dark_bold
            cell.border = total_border
            cell.alignment = left_align if c_idx == 4 else center

        widths = {1: 10, 2: 11, 3: 13, 4: 26, 5: 16, 6: 11}
        for c_idx, w in widths.items():
            ws.column_dimensions[get_column_letter(c_idx)].width = w
        for c_idx in range(c_loc, c_sku):
            ws.column_dimensions[get_column_letter(c_idx)].width = 11.5
        for c_idx in range(c_sku, total_cols + 1):
            ws.column_dimensions[get_column_letter(c_idx)].width = 15.5
        ws.freeze_panes = f"{get_column_letter(c_loc)}{data_start}"

    populate_individual_sheet(ws_sa, data.get("individuals", []), data.get("individuals_total", {}))

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
