"""Offline WGS84 point-in-polygon lookup against the bundled Cambodia COD-AB."""
import gzip
import json
from collections import defaultdict
from functools import lru_cache
from math import asin, cos, floor, radians, sin, sqrt
from pathlib import Path

BOUNDARIES = Path(__file__).resolve().parents[1] / "data" / "kh_boundaries.json.gz"


@lru_cache(maxsize=1)
def boundary_index():
    with gzip.open(BOUNDARIES, "rt", encoding="utf-8") as stream:
        data = json.load(stream)
    cells = defaultdict(list)
    for row in data["communes"]:
        for polygon in row["polygons"]:
            xs, ys = zip(*polygon[0])
            bounds = min(xs), min(ys), max(xs), max(ys)
            for x in range(floor(bounds[0]*10), floor(bounds[2]*10)+1):
                for y in range(floor(bounds[1]*10), floor(bounds[3]*10)+1):
                    cells[x, y].append((bounds, polygon, row))
    return cells, data["provinces"]


def in_ring(x, y, ring):
    inside = False
    ax, ay = ring[-1]
    for bx, by in ring:
        if (ay > y) != (by > y) and x < (bx-ax)*(y-ay)/(by-ay) + ax:
            inside = not inside
        ax, ay = bx, by
    return inside


@lru_cache(maxsize=1)
def _all_communes():
    with gzip.open(BOUNDARIES, "rt", encoding="utf-8") as stream:
        data = json.load(stream)
    return data["communes"]


def _nearest_commune(lat, lon, cells):
    cx, cy = floor(lon * 10), floor(lat * 10)
    best_row = None
    best_dist_sq = float("inf")
    seen_codes = set()
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for _bounds, rings, row in cells.get((cx + dx, cy + dy), ()):
                code = row.get("code")
                if code in seen_codes:
                    continue
                seen_codes.add(code)
                for px, py in rings[0]:
                    d2 = (px - lon) ** 2 + (py - lat) ** 2
                    if d2 < best_dist_sq:
                        best_dist_sq = d2
                        best_row = row
    if best_row is not None:
        return tuple(best_row["names"])
    # Fallback across all Cambodia communes by centroid distance so no pin is left blank.
    for row in _all_communes():
        center = row.get("center")
        if not center or len(center) < 2:
            continue
        d2 = (center[0] - lon) ** 2 + (center[1] - lat) ** 2
        if d2 < best_dist_sq:
            best_dist_sq = d2
            best_row = row
    if best_row is not None:
        return tuple(best_row["names"])
    return None, None, None


@lru_cache(maxsize=8192)
def administrative_area(lat, lon):
    if lat is None or lon is None:
        return None, None, None
    lat_f, lon_f = float(lat), float(lon)
    cells, _ = boundary_index()
    for (west, south, east, north), rings, row in cells.get((floor(lon_f * 10), floor(lat_f * 10)), ()):
        if west <= lon_f <= east and south <= lat_f <= north and in_ring(lon_f, lat_f, rings[0]):
            if not any(in_ring(lon_f, lat_f, hole) for hole in rings[1:]):
                return tuple(row["names"])
    return _nearest_commune(lat_f, lon_f, cells)


def distance_km(start, end):
    lat1, lon1 = map(radians, start)
    lat2, lon2 = map(radians, end)
    a = sin((lat2-lat1)/2)**2 + cos(lat1)*cos(lat2)*sin((lon2-lon1)/2)**2
    return 12742.0176 * asin(sqrt(min(1, a)))


def boundary_map(west, south, east, north, detail):
    cells, provinces = boundary_index()
    if detail:
        rows = {}
        # Clip to the country before iterating, even for worldwide viewports.
        for x in range(max(1020, floor(west*10)), min(1081, floor(east*10)+1)):
            for y in range(max(90, floor(south*10)), min(150, floor(north*10)+1)):
                for bounds, _, row in cells.get((x, y), ()):
                    if bounds[2]>=west and bounds[0]<=east and bounds[3]>=south and bounds[1]<=north:
                        rows[row["code"]] = row
        features = rows.values()
    else:
        features = provinces
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"name": row["names"][-1], "code": row["code"], "center": row["center"]},
         "geometry": {"type": "MultiPolygon", "coordinates": row["polygons"]}} for row in features]}
