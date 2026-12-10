# scripts/build_villages_index.py
# Parses private-data/Cambodia_Villages_2026.kml (14,533 official MLMUPC villages)
# into a compact JSON array for Cloudflare KV (_kh_villages.json, 0 D1 reads):
#   [[lat, lon, name_km, name_en, commune_en], ...]

import json
import os
import xml.etree.ElementTree as ET


def main():
    villages = []
    for ev, el in ET.iterparse("private-data/Cambodia_Villages_2026.kml", events=("end",)):
        if el.tag.split("}")[-1] != "Placemark":
            continue
        data = {}
        coords = ""
        for c in el.iter():
            t = c.tag.split("}")[-1]
            if t == "Data":
                k = c.attrib.get("name", "")
                val_el = next((sub for sub in c if sub.tag.split("}")[-1] == "value"), None)
                if k and val_el is not None:
                    data[k] = (val_el.text or "").strip()
            elif t == "coordinates" and not coords:
                coords = (c.text or "").strip()
        if coords:
            parts = coords.split(",")
            if len(parts) >= 2:
                try:
                    lon = round(float(parts[0]), 5)
                    lat = round(float(parts[1]), 5)
                    n_km = data.get("name_km", "")
                    n_en = data.get("name_en", "")
                    com_full = data.get("commune", "")
                    com_en = com_full.split("·")[0].strip() if "·" in com_full else com_full
                    if lat and lon and (n_km or n_en):
                        villages.append([lat, lon, n_km, n_en, com_en])
                except ValueError:
                    pass
        el.clear()

    out_path = "private-data/kh_villages.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(villages, f, ensure_ascii=False, separators=(",", ":"))
    size = os.path.getsize(out_path)
    print(f"Built {out_path}: {len(villages)} villages, {size / 1024:.1f} KB")
    if villages:
        print("Sample:", villages[0], villages[-1])


if __name__ == "__main__":
    main()
