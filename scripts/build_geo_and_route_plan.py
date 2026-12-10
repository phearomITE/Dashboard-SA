# scripts/build_geo_and_route_plan.py
# Builds two lightweight JSON assets for Cloudflare KV (0 D1 reads):
#   1. private-data/kh_boundaries.geojson  — 1,652 simplified Cambodia Commune polygons from Map_KML.kml + Location_All.xlsx
#   2. private-data/sa_route_plan_2026-12.json — Parsed Dec 2026 SA Route Plan mapped to official Communes/Districts via NCDD gazetteer

import csv
import json
import math
import os
import re
import xml.etree.ElementTree as ET
from collections import defaultdict
import openpyxl


def norm_km(s: str) -> str:
    s = str(s or "").strip()
    s = s.replace("\u200b", "").replace("\u200c", "").replace("\u200d", "").replace("\ufeff", "")
    s = re.sub(r"\s+", "", s)
    return s.lower()


def norm_en(s: str) -> str:
    s = str(s or "").strip().lower()
    s = re.sub(r"[^a-z0-9]+", "", s)
    return s


def strip_kh_prefix(s: str) -> str:
    s = norm_km(s)
    for pref in ("ភូមិ", "ឃុំ", "សង្កាត់", "ស្រុក", "ក្រុង", "ខណ្ឌ", "ខេត្ត", "រាជធានី"):
        if s.startswith(pref):
            s = s[len(pref):]
    return s


def dp_simplify(pts, eps):
    if len(pts) <= 4:
        return pts
    # Iterative Douglas-Peucker for speed and no recursion limit issues
    keep = [False] * len(pts)
    keep[0] = True
    keep[-1] = True
    stack = [(0, len(pts) - 1)]
    eps2 = eps * eps
    while stack:
        a, b = stack.pop()
        if b - a <= 1:
            continue
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        len2 = dx * dx + dy * dy
        max_d2 = -1.0
        idx = -1
        for i in range(a + 1, b):
            px, py = pts[i]
            if len2 == 0.0:
                d2 = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = ((px - ax) * dx + (py - ay) * dy) / len2
                if t < 0.0:
                    t = 0.0
                elif t > 1.0:
                    t = 1.0
                cx, cy = ax + t * dx, ay + t * dy
                d2 = (px - cx) ** 2 + (py - cy) ** 2
            if d2 > max_d2:
                max_d2 = d2
                idx = i
        if max_d2 > eps2 and idx != -1:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    out = [pts[i] for i in range(len(pts)) if keep[i]]
    if len(out) < 4:
        return pts[:4]
    if out[0] != out[-1]:
        out.append(out[0])
    return out


def parse_coords(text):
    pts = []
    for tok in (text or "").strip().split():
        parts = tok.split(",")
        if len(parts) >= 2:
            try:
                pts.append((float(parts[0]), float(parts[1])))
            except ValueError:
                pass
    return pts


def load_location_all():
    wb = openpyxl.load_workbook("private-data/Location_All.xlsx", read_only=True)
    ws = wb.active
    by_com = {}
    for i, r in enumerate(ws.iter_rows(values_only=True)):
        if i == 0:
            continue
        cc = str(r[0] or "").strip().zfill(6)
        if not cc or cc == "000000":
            continue
        by_com[cc] = {
            "com_code": cc,
            "pro_code": str(r[1] or "").strip().zfill(2),
            "province": str(r[2] or "").strip(),
            "province_km": str(r[3] or "").strip(),
            "dis_code": str(r[4] or "").strip().zfill(4),
            "district": str(r[5] or "").strip(),
            "district_km": str(r[6] or "").strip(),
            "commune": str(r[8] or "").strip(),
            "commune_km": str(r[9] or "").strip(),
            "dealer": str(r[11] or "").strip().upper(),
            "region": str(r[12] or "").strip().upper(),
        }
    wb.close()
    return by_com


def build_boundaries(by_com):
    features = []
    # Tolerance 0.0022 deg (~240m) keeps clean commune borders while keeping file ~1.5-2.0 MB
    EPS = 0.0022
    for event, elem in ET.iterparse("private-data/Map_KML.kml", events=("end",)):
        if elem.tag.split("}")[-1] != "Placemark":
            continue
        ext = {}
        polys = []
        for child in elem.iter():
            tag = child.tag.split("}")[-1]
            if tag == "SimpleData":
                ext[child.attrib.get("name", "")] = (child.text or "").strip()
            elif tag == "Polygon":
                # Take outerBoundaryIs linear ring
                for sub in child.iter():
                    if sub.tag.split("}")[-1] == "outerBoundaryIs":
                        for c2 in sub.iter():
                            if c2.tag.split("}")[-1] == "coordinates":
                                pts = parse_coords(c2.text)
                                if len(pts) >= 4:
                                    simp = dp_simplify(pts, EPS)
                                    ring = [[round(x, 4), round(y, 4)] for x, y in simp]
                                    if len(ring) >= 4:
                                        polys.append([ring])
                                break
                        break
        cc = str(ext.get("COM_CODE", "")).strip().zfill(6)
        info = by_com.get(cc, {})
        if polys:
            # Compute approximate center from largest ring
            main_ring = max(polys, key=lambda p: len(p[0]))[0]
            cx = round(sum(pt[0] for pt in main_ring) / len(main_ring), 4)
            cy = round(sum(pt[1] for pt in main_ring) / len(main_ring), 4)
            geom = (
                {"type": "Polygon", "coordinates": polys[0]}
                if len(polys) == 1
                else {"type": "MultiPolygon", "coordinates": polys}
            )
            dealer = info.get("dealer") or ext.get("0001- DEALER 20241022_DEALER") or ""
            region = info.get("region") or ""
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "code": cc,
                        "name": info.get("commune") or ext.get("HRName") or cc,
                        "district": info.get("district") or "",
                        "province": info.get("province") or "",
                        "dealer": dealer,
                        "region": region,
                        "center": [cx, cy],
                    },
                    "geometry": geom,
                }
            )
        elem.clear()

    gj = {"type": "FeatureCollection", "features": features}
    out_path = "private-data/kh_boundaries.geojson"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(gj, f, ensure_ascii=False, separators=(",", ":"))
    size = os.path.getsize(out_path)
    print(f"Built {out_path}: {len(features)} features, {size / 1024:.1f} KB")
    return features


def build_route_plan(by_com):
    # Index NCDD villages & communes by (dealer, name_km) and (region, name_km) and global
    vil_by_dealer = defaultdict(set)
    vil_by_region = defaultdict(set)
    vil_global = defaultdict(set)
    com_by_dealer_km = defaultdict(set)
    com_by_dealer_en = defaultdict(set)
    com_by_region_km = defaultdict(set)
    com_by_region_en = defaultdict(set)
    dis_by_dealer_km = defaultdict(set)
    dis_by_dealer_en = defaultdict(set)

    for cc, info in by_com.items():
        dlr = info["dealer"]
        reg = info["region"]
        ckm = strip_kh_prefix(info["commune_km"])
        cen = norm_en(info["commune"])
        dkm = strip_kh_prefix(info["district_km"])
        den = norm_en(info["district"])
        if ckm:
            com_by_dealer_km[(dlr, ckm)].add(cc)
            com_by_region_km[(reg, ckm)].add(cc)
        if cen:
            com_by_dealer_en[(dlr, cen)].add(cc)
            com_by_region_en[(reg, cen)].add(cc)
        if dkm:
            dis_by_dealer_km[(dlr, dkm)].add(info["district"])
        if den:
            dis_by_dealer_en[(dlr, den)].add(info["district"])

    with open("private-data/ncdd_locations.csv", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            if r.get("level") != "4":
                continue
            cc = str(r.get("parent_code") or "").strip().zfill(6)
            info = by_com.get(cc)
            if not info:
                continue
            vkm = strip_kh_prefix(r.get("name_km") or "")
            ven = norm_en(r.get("name_en") or "")
            if vkm:
                vil_by_dealer[(info["dealer"], vkm)].add(cc)
                vil_by_region[(info["region"], vkm)].add(cc)
                vil_global[vkm].add(cc)
            if ven:
                vil_by_dealer[(info["dealer"], ven)].add(cc)
                vil_by_region[(info["region"], ven)].add(cc)

    # Find route plan xlsx in private-data
    rp_file = None
    for fn in os.listdir("private-data"):
        if "Route Plan" in fn and fn.endswith(".xlsx"):
            rp_file = os.path.join("private-data", fn)
            break
    if not rp_file:
        raise FileNotFoundError("No Route Plan *.xlsx found in private-data/")

    wb = openpyxl.load_workbook(rp_file, read_only=True)
    plans = {}
    total_cells = 0
    matched_cells = 0

    for sheet_name in wb.sheetnames:
        if sheet_name.lower() == "sheet1":
            continue
        ws = wb[sheet_name]
        day_cols = {}  # col_idx -> day_num (1..31)
        for row_idx, r in enumerate(ws.iter_rows(values_only=True)):
            if row_idx == 0:
                continue
            if row_idx == 1:
                for ci, val in enumerate(r):
                    if ci < 9 or val is None:
                        continue
                    s = str(val).strip()
                    m = re.search(r"(\d{1,2})", s)
                    if m:
                        dnum = int(m.group(1))
                        if 1 <= dnum <= 31:
                            day_cols[ci] = dnum
                continue
            if not r or len(r) < 10:
                continue
            emp_raw = str(r[1] or "").strip()
            emp_digits = re.sub(r"\D+", "", emp_raw)
            if not emp_digits or len(emp_digits) < 5:
                continue
            sa_name = str(r[2] or "").strip()
            reg = str(r[7] or "").strip().upper()
            dlr = str(r[8] or "").strip().upper()
            if not reg:
                mreg = re.match(r"(R\d)", sheet_name.upper())
                reg = mreg.group(1) if mreg else ""

            emp_days = {}
            for ci, dnum in day_cols.items():
                if ci >= len(r) or r[ci] is None:
                    continue
                raw = str(r[ci]).strip()
                if not raw:
                    continue
                low = raw.lower()
                if "day off" in low or low in ("off", "al", "holiday", "-"):
                    emp_days[str(dnum)] = {"off": True, "raw": raw[:80]}
                    continue

                total_cells += 1
                matched_coms = set()

                # 1. Extract explicit Khmer village/commune names + substring match within Dealer/Region
                raw_norm_km = norm_km(raw)
                raw_norm_en = norm_en(raw)
                tokens = re.split(r"[_\n\r,;()\[\]/+\-&]+", raw)
                for tok in tokens:
                    tok_s = re.sub(r"\s+\d{2,4}$", "", tok.strip()).strip()
                    if not tok_s:
                        continue
                    sub_parts = re.split(r"(?=ភូមិ|ឃុំ|សង្កាត់)", tok_s)
                    for sp in sub_parts:
                        sp = re.sub(r"\s+\d{2,4}$", "", sp.strip()).strip()
                        if not sp:
                            continue
                        clean_km = strip_kh_prefix(sp)
                        if len(clean_km) >= 2:
                            if sp.startswith("ឃុំ") or sp.startswith("សង្កាត់"):
                                matched_coms |= com_by_dealer_km.get((dlr, clean_km), set())
                                if not matched_coms:
                                    matched_coms |= com_by_region_km.get((reg, clean_km), set())
                            elif sp.startswith("ភូមិ"):
                                hit = vil_by_dealer.get((dlr, clean_km), set())
                                if not hit:
                                    hit = vil_by_region.get((reg, clean_km), set())
                                matched_coms |= hit
                            else:
                                hit = (
                                    com_by_dealer_km.get((dlr, clean_km), set())
                                    or vil_by_dealer.get((dlr, clean_km), set())
                                )
                                matched_coms |= hit
                        clean_en = norm_en(sp)
                        if len(clean_en) >= 3:
                            hit_en = (
                                com_by_dealer_en.get((dlr, clean_en), set())
                                or com_by_region_en.get((reg, clean_en), set())
                                or vil_by_dealer.get((dlr, clean_en), set())
                            )
                            matched_coms |= hit_en

                # 2. Substring fallback against this Dealer's communes & districts (catches e.g. 'Ruessei Kaev-St.907', 'Phsar Kandal', 'ប៉ោយប៉ែត')
                if not matched_coms:
                    for (d_k, ckm), ccs in com_by_dealer_km.items():
                        if d_k == dlr and len(ckm) >= 3 and ckm in raw_norm_km:
                            matched_coms |= ccs
                    for (d_k, cen), ccs in com_by_dealer_en.items():
                        if d_k == dlr and len(cen) >= 4 and cen in raw_norm_en:
                            matched_coms |= ccs
                if not matched_coms:
                    for (d_k, vkm), ccs in vil_by_dealer.items():
                        if d_k == dlr and len(vkm) >= 4 and vkm in raw_norm_km:
                            matched_coms |= ccs

                if matched_coms:
                    matched_cells += 1
                com_names = sorted({by_com[cc]["commune"] for cc in matched_coms if cc in by_com})
                dis_names = sorted({by_com[cc]["district"] for cc in matched_coms if cc in by_com})
                emp_days[str(dnum)] = {
                    "raw": re.sub(r"\s+", " ", raw)[:120],
                    "c": com_names,
                    "d": dis_names,
                }

            if emp_days:
                plans[emp_digits] = {
                    "n": sa_name,
                    "r": reg,
                    "dlr": dlr,
                    "days": emp_days,
                }

    wb.close()
    out = {"month": "2026-12", "plans": plans}
    out_path = "private-data/sa_route_plan_2026-12.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    size = os.path.getsize(out_path)
    pct = (matched_cells / total_cells * 100) if total_cells else 0
    print(f"Built {out_path}: {len(plans)} SAs, {matched_cells}/{total_cells} ({pct:.1f}%) planned day-cells mapped to official Communes, {size / 1024:.1f} KB")


if __name__ == "__main__":
    by_com = load_location_all()
    print(f"Loaded Location_All.xlsx: {len(by_com)} communes")
    build_boundaries(by_com)
    build_route_plan(by_com)
