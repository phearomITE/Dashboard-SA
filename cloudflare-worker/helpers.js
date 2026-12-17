// cloudflare-worker/helpers.js
// Pure ES-module helpers for Dashboard-SA on Cloudflare Workers + D1 (zero Node deps)

export const REPORT_DAILY_REGIONS = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"];

export const REPORT_DAILY_DEALERS = [
  ["R1", "CA1"], ["R1", "CA2"], ["R1", "CA3"], ["R1", "CA4"], ["R1", "CA5"],
  ["R1", "CA6"], ["R1", "CA7"], ["R1", "CA8"], ["R1", "CA9"], ["R1", "PTM6"],
  ["R2", "BTI6"], ["R2", "CPH2"], ["R2", "KDL1"], ["R2", "KHT3"], ["R2", "KRV5"],
  ["R2", "KSV5"], ["R2", "KTB1"], ["R2", "PKB4"], ["R2", "PMR5"], ["R2", "SVA7"],
  ["R2", "SVR4"], ["R2", "TAK2"],
  ["R3", "CUK7"], ["R3", "KKG3"], ["R3", "KPS7"], ["R3", "KPT2"], ["R3", "KSM1"],
  ["R3", "KSP3"], ["R3", "KTR4"], ["R3", "PNP6"], ["R3", "SRA5"], ["R3", "TPG2"],
  ["R4", "BTB1"], ["R4", "BVL6"], ["R4", "KCG4"], ["R4", "KTL6"], ["R4", "MRS5"],
  ["R4", "PLN4"], ["R4", "PUS5"], ["R4", "VVG1"],
  ["R5", "BMC2"], ["R5", "CHK6"], ["R5", "KRG7"], ["R5", "KTH2"], ["R5", "KTM8"],
  ["R5", "PPR8"], ["R5", "PPT3"], ["R5", "PUK7"], ["R5", "SRP1"],
  ["R6", "BTY8"], ["R6", "KCM1"], ["R6", "MMT3"], ["R6", "STT4"], ["R6", "TKM2"],
  ["R7", "BKE7"], ["R7", "KRT1"], ["R7", "KSA5"], ["R7", "MDK2"], ["R7", "RTK4"],
  ["R7", "SNL6"], ["R7", "STR3"],
  ["R8", "AVG4"], ["R8", "CKS1"], ["R8", "PVH3"], ["R8", "SMR5"],
];

export const REPORT_DAILY_SKUS = [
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
];

export const PERFORMANCE_PRODUCTS = [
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
];

const SKU_PATTERNS = [
  ["C COLA CAN 330ML (Zero Sugar)", /c[\s-]*cola.*330.*zero|cola.*zero\s*sugar/i],
  ["C COLA CAN 250ML", /c[\s-]*cola.*250/i],
  ["C COLA CAN 330ML", /c[\s-]*cola.*330/i],
  ["C ENERGY DRINK CAN 250ML", /c[\s-]*energy.*250|cambodia\s*energy/i],
  ["C SPORT DRINK PET 500ML", /(?:c[\s-]*)?sp(?:or|ro)t.*500/i],
  ["WATER PET 1.5L", /water.*1[.,]5\s*l/i],
  ["WATER PET 500ML", /water.*500/i],
  ["WATER PET 350ML", /water.*350/i],
  ["EXPREZ MELON CAN 330ML", /exprez.*melon/i],
  ["EXPREZ STRAWBERRY CAN 330ML", /exprez.*straw/i],
  ["EXPREZ PET 300ML", /exprez.*pet.*300|exprez.*300/i],
  ["IZE PET 300ML", /ize.*pet.*300/i],
  ["IZE PET 500ML", /ize.*pet.*500/i],
  ["IZE PET 1.5L", /ize.*pet.*1[.,]5/i],
  ["IZE CAN 250ML", /ize.*can.*250/i],
  ["IZE CAN 330ML", /ize.*can.*330/i],
  ["WURKZ ICE CAN 250ML", /wurkz\s*ice/i],
  ["DAZZ SUGAR FREE CAN 250ML", /dazz.*sugar\s*free/i],
];

const PRODUCT_PATTERNS = [
  ["Cambodia Cola 330ml(Zero Sugar)", /c[\s-]*cola.*330.*zero|cola.*zero\s*sugar/i],
  ["Cambodia Cola 250ml", /c[\s-]*cola.*250/i],
  ["Cambodia Cola 330ml", /c[\s-]*cola.*330/i],
  ["Cambodia Energy", /c[\s-]*energy.*250|cambodia\s*energy/i],
  ["Cambodia Sport Drink 500ml", /(?:c[\s-]*)?sp(?:or|ro)t.*500/i],
  ["Water 1.5L", /water.*1[.,]5\s*l/i],
  ["Water 500ml", /water.*500/i],
  ["Water 350ml", /water.*350/i],
  ["Exprez Can Melon", /exprez.*melon/i],
  ["Exprez Can Strawberry", /exprez.*straw/i],
  ["Exprez PET 300ml", /exprez.*pet.*300|exprez.*300/i],
  ["Ize PET 300ml", /ize.*pet.*300/i],
  ["Ize PET 500ml", /ize.*pet.*500/i],
  ["Ize PET 1.5L", /ize.*pet.*1[.,]5/i],
  ["Ize Can 250ml", /ize.*can.*250/i],
  ["Ize Can 330ml", /ize.*can.*330/i],
  ["Wurkz Ice", /wurkz\s*ice/i],
  ["Dazz Sugar Free", /dazz.*sugar\s*free/i],
  ["Wurkz", /wurkz.*250|\bwurkz\b/i],
  ["Dazz", /dazz.*250|\bdazz\b/i],
  ["CBC 4.4", /cb[c]?\s*(?:can\s*)?4[.,]4/i],
  ["CBL Can", /\bcbl\b.*330|\bcbl\s*can\b/i],
  ["CBB Can", /\bcbb\b.*330|\bcbb\s*can\b/i],
  ["CBC Can", /\bcb[c]?\s*can\s*330\b|\bcbc\s*can\b/i],
];

export const CONTROLLERS_BY_REGION = {
  R1: [{ name: "Sovannry ON", username: "SovannryOn", user_id: 1624535403 }],
  R2: [{ name: "Nop Rathchantha", username: "RathchanthaNop", user_id: 1480784591 }],
  R3: [{ name: "SAMNANG-CE(R3)", username: "Nang230526", user_id: 5958360537 }],
  R4: [{ name: "Noeum Makly CE (R4)", username: "MaklyNoeum", user_id: 1091285936 }],
  R5: [{ name: "CHAN Sela", username: "ChanSela", user_id: 1126458709 }],
  R6: [{ name: "HOUTH Maneth", username: "ManethHouth", user_id: 1207807918 }],
  R7: [{ name: "HOUTH Maneth", username: "ManethHouth", user_id: 1207807918 }],
  R8: [{ name: "CHAN Sela", username: "ChanSela", user_id: 1126458709 }],
};

export const GLOBAL_MANAGEMENT_USER_IDS = new Set([5400514256, 8073688537]);

/** Current Cambodia local time (UTC+7) as a Date whose UTC fields hold local wall-clock time. */
export function localNowDate(ms = Date.now()) {
  return new Date(ms + 7 * 3600 * 1000);
}

export function pad2(n) {
  return String(n).padStart(2, "0");
}

export function formatLocalISO(d = localNowDate()) {
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`
  );
}

export function localTodayStr(d = localNowDate()) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function addDaysStr(isoDay, delta) {
  const [y, m, day] = isoDay.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day + delta));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function normalizeGroupName(name) {
  return String(name || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

export function regionFromGroup(name) {
  const m = String(name || "").toUpperCase().match(/\b(R[1-8])\b/);
  return m ? m[1] : "";
}

export function groupCodeFromName(name) {
  const s = String(name || "").toUpperCase();
  const reg = regionFromGroup(s);
  const m = s.match(/\b(R[1-8])\s*[-_ ]*(?:SA\s*[-_ ]*)?([A-Z]{2,4}\d)\b/);
  if (m) return `${m[1]}-${m[2]}`;
  const d = s.match(/\b([A-Z]{2,4}\d)\b/);
  if (reg && d) return `${reg}-${d[1]}`;
  return "";
}

export function isControlGroup(groupId, groupName, controllerAlertGroupId = -1004464440125) {
  const gid = Number(groupId || 0);
  if (gid && gid === Number(controllerAlertGroupId || -1004464440125)) return true;
  return /^sa[\s_-]*controll?$/i.test(String(groupName || "").trim());
}

export const OFFICIAL_DEALER_SET = new Set(REPORT_DAILY_DEALERS.map(([, d]) => d));

const DEALER_ALIASES = {
  "KPT2&KEP": "KPT2",
  "KPT2& KEP": "KPT2",
  "KPT2/KEP": "KPT2",
  "KSP7": "KPS7",
};

export function normalizeDealerCode(dealer, groupName = "") {
  const raw = String(dealer || "").trim().toUpperCase();
  const compact = raw.replace(/\s+/g, "");
  if (DEALER_ALIASES[raw]) return DEALER_ALIASES[raw];
  if (DEALER_ALIASES[compact]) return DEALER_ALIASES[compact];
  if (OFFICIAL_DEALER_SET.has(raw)) return raw;
  const code = groupCodeFromName(groupName);
  const fromGrp = code && code.includes("-") ? code.split("-")[1] : "";
  if (DEALER_ALIASES[fromGrp]) return DEALER_ALIASES[fromGrp];
  if (OFFICIAL_DEALER_SET.has(fromGrp)) return fromGrp;
  const m = raw.match(/\b([A-Z]{2,4}\d)\b/);
  if (m && OFFICIAL_DEALER_SET.has(m[1])) return m[1];
  return "";
}

export function canonicalDashboardGroupName(name) {
  const raw = String(name || "").trim();
  if (/^R3\s*-\s*Specialist\s*Retail\s*\(\s*KSM1\s*\)$/i.test(raw)) {
    return "R3-SA-KSM1(kompong som)";
  }
  if (/^R3\s*-\s*COMMANDO\s*-\s*\(\s*KTR4\s*\)/i.test(raw)) {
    return "R3-SA-KTR4(kompong trach)";
  }
  if (/^R3\s*-\s*KPT2\s*Sale\s*Commando/i.test(raw)) {
    return "R3-SA-KPT2(Kampot)";
  }
  return raw;
}

export function positionBucket(position) {
  const p = String(position || "").trim().toLowerCase();
  if (p.includes("commando")) return "commando";
  if (p.includes("leader")) return "sa_leader";
  if (p.includes("ws") || p.includes("support")) return "sa_ws";
  return "sa";
}

export function reportDetails(caption) {
  const out = {};
  if (!caption) return out;
  for (const raw of String(caption).split(/\r?\n/)) {
    const idx = raw.indexOf(":");
    if (idx < 0) continue;
    const key = raw.slice(0, idx).trim().toLowerCase();
    const val = raw.slice(idx + 1).trim();
    if (!val) continue;
    if (key.includes("outlet name")) out["outlet name"] = val;
    else if (key.includes("outlet type")) out["outlet type"] = val;
    else if (key.includes("dealer")) out["dealer"] = val;
    else if (key.includes("location") || key.includes("ទីតាំង")) out["location"] = val;
    else if (key.includes("telephone") || key.includes("phone")) out["telephone"] = val;
    else if (key === "id" || key.includes("employee id") || key.includes("sa id")) out["id"] = val;
  }
  return out;
}

export function looksLikeSaleForm(text) {
  if (!text) return false;
  const s = String(text).toLowerCase();
  return (
    (s.includes("outlet name") || s.includes("dealer:") || s.includes("c cola")) &&
    s.includes(":")
  );
}

export function extractPurchasedSkus(caption) {
  const found = new Set();
  if (!caption) return found;
  for (const raw of String(caption).split(/\r?\n/)) {
    const idx = raw.indexOf(":");
    if (idx < 0) continue;
    const label = raw.slice(0, idx);
    const val = raw.slice(idx + 1).trim();
    if (!val) continue;
    const m = val.match(/(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)/);
    if (!m || Number(m[1]) <= 0) continue;
    for (const [sku, pat] of SKU_PATTERNS) {
      if (pat.test(label)) {
        found.add(sku);
        break;
      }
    }
  }
  return found;
}

export function extractProductQuantities(caption) {
  const out = {};
  if (!caption) return out;
  for (const raw of String(caption).split(/\r?\n/)) {
    const idx = raw.indexOf(":");
    if (idx < 0) continue;
    const label = raw.slice(0, idx);
    const val = raw.slice(idx + 1).trim();
    if (!val) continue;
    const m = val.match(/(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)/);
    if (!m) continue;
    const q = Number(m[1]);
    if (!Number.isFinite(q) || q <= 0) continue;
    for (const [prod, pat] of PRODUCT_PATTERNS) {
      if (pat.test(label)) {
        out[prod] = (out[prod] || 0) + q;
        break;
      }
    }
  }
  return out;
}

export function cleanNum(v) {
  const r = Math.round(Number(v || 0) * 100) / 100;
  return Number.isInteger(r) ? r : r;
}

export function normalizeSalesType(raw) {
  const s = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!s || s === "RT" || s === "R/T" || s === "RETAIL") return "RT";
  if (s === "WS" || s === "W/S" || s === "WHOLESALE") return "WS";
  return String(raw || "").trim();
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function escapeXml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Pure-JS zero-dependency Excel SpreadsheetML (.xls) / XML workbook builder.
 * Opens cleanly in Microsoft Excel, LibreOffice, and Google Sheets with multiple sheets,
 * bold Chip Mong green headers, and zero Worker CPU overhead.
 */
export function buildExcelXml(sheets) {
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    "<Styles>",
    '<Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#14532D" ss:Pattern="Solid"/><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/></Style>',
    '<Style ss:ID="tot"><Font ss:Bold="1" ss:Color="#0F172A"/><Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>',
    '<Style ss:ID="ttl"><Font ss:Bold="1" ss:Size="12" ss:Color="#14532D"/></Style>',
    '<Style ss:ID="num"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>',
    "</Styles>",
  ];
  for (const sheet of sheets) {
    parts.push(`<Worksheet ss:Name="${escapeXml(sheet.name.slice(0, 31))}"><Table>`);
    for (const row of sheet.rows) {
      const style = row.style ? ` ss:StyleID="${row.style}"` : "";
      parts.push(`<Row>`);
      for (const cell of row.cells) {
        if (typeof cell === "number" && Number.isFinite(cell)) {
          parts.push(`<Cell${style || ' ss:StyleID="num"'}><Data ss:Type="Number">${cell}</Data></Cell>`);
        } else {
          parts.push(`<Cell${style}><Data ss:Type="String">${escapeXml(cell)}</Data></Cell>`);
        }
      }
      parts.push("</Row>");
    }
    parts.push("</Table></Worksheet>");
  }
  parts.push("</Workbook>");
  return parts.join("");
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "X-Powered-By": "Cloudflare-Workers-D1",
      ...extraHeaders,
    },
  });
}

let MEM_VILLAGE_GRID = null;

export async function loadVillageGrid(env) {
  if (MEM_VILLAGE_GRID) return MEM_VILLAGE_GRID;
  if (!env?.ASSETS_KV) return null;
  const rows = await env.ASSETS_KV.get("_kh_villages.json", "json").catch(() => null);
  if (!Array.isArray(rows) || !rows.length) return null;
  const grid = new Map();
  for (let i = 0; i < rows.length; i++) {
    const v = rows[i];
    const key = `${Math.floor(v[0] * 10)}:${Math.floor(v[1] * 10)}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(v);
  }
  MEM_VILLAGE_GRID = grid;
  return grid;
}

export function findNearestVillage(grid, lat, lon) {
  if (!grid || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const bx = Math.floor(lat * 10);
  const by = Math.floor(lon * 10);
  let best = null;
  let bestD2 = Infinity;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const bucket = grid.get(`${bx + dx}:${by + dy}`);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const v = bucket[i];
        const dLat = v[0] - lat;
        const dLon = v[1] - lon;
        const d2 = dLat * dLat + dLon * dLon;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = v;
        }
      }
    }
  }
  if (!best || bestD2 > 0.04) return null; // > ~22 km away -> outside Cambodia
  const km = best[2] || "";
  const en = best[3] || "";
  return {
    village_km: km,
    village_en: en,
    village: km ? `ភូមិ ${km}${en ? ` (${en})` : ""}` : en,
    commune_en: best[4] || "",
  };
}

let MEM_P516 = null;

export function normComKey(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\b(ti\s*(muoy|pir|bei|buon|pram|prammuoy)|[1-9])\b/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

export async function loadPriority516(env) {
  if (MEM_P516) return MEM_P516;
  if (!env?.ASSETS_KV) return null;
  const raw = await env.ASSETS_KV.get("_kh_priority_516.json", "json").catch(() => null);
  if (!raw || !Array.isArray(raw.communes)) return null;
  const byExact = new Map();
  const byBase = new Map();
  for (const c of raw.communes) {
    const ck = normComKey(c.commune);
    const dk = normComKey(c.district);
    const exact = String(c.commune || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (exact) {
      if (!byExact.has(exact)) byExact.set(exact, c);
      if (dk) byExact.set(`${exact}|${dk}`, c);
    }
    if (ck) {
      if (!byBase.has(ck)) byBase.set(ck, c);
      if (dk) byBase.set(`${ck}|${dk}`, c);
    }
  }
  MEM_P516 = { ...raw, byExact, byBase };
  return MEM_P516;
}

export function matchCommune516(p516, commune, district = "") {
  if (!p516 || !commune) return null;
  const exact = String(commune || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
  const dk = normComKey(district);
  if (exact) {
    if (dk && p516.byExact.has(`${exact}|${dk}`)) return p516.byExact.get(`${exact}|${dk}`);
    if (p516.byExact.has(exact)) return p516.byExact.get(exact);
  }
  const ck = normComKey(commune);
  if (ck) {
    if (dk && p516.byBase.has(`${ck}|${dk}`)) return p516.byBase.get(`${ck}|${dk}`);
    if (p516.byBase.has(ck)) return p516.byBase.get(ck);
  }
  return null;
}
