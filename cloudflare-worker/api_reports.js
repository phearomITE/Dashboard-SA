// cloudflare-worker/api_reports.js
// Native Cloudflare D1 implementations for Report Daily, Performance Product, Live Map, Analytics, Activity & Miss Report.

import {
  PERFORMANCE_PRODUCTS,
  REPORT_DAILY_DEALERS,
  REPORT_DAILY_REGIONS,
  REPORT_DAILY_SKUS,
  addDaysStr,
  buildExcelXml,
  canonicalDashboardGroupName,
  cleanNum,
  extractProductQuantities,
  extractPurchasedSkus,
  findNearestVillage,
  formatLocalISO,
  groupCodeFromName,
  haversineKm,
  loadPriority516,
  loadVillageGrid,
  matchCommune516,
  localNowDate,
  localTodayStr,
  normalizeDealerCode,
  normalizeSalesType,
  positionBucket,
  regionFromGroup,
  reportDetails,
} from "./helpers.js";

const REGION_INDEX = Object.fromEntries(REPORT_DAILY_REGIONS.map((r, i) => [r, i]));

function emptyBucket(region, dealer = null) {
  const row = {
    region,
    total_all_sa: 0,
    sa: 0,
    sa_ws: 0,
    commando: 0,
    sa_leader: 0,
    al: 0,
    active: 0,
    district: 0,
    commune: 0,
    outlets_visit: 0,
    avg_outlets_visit: 0,
    skus: Object.fromEntries(REPORT_DAILY_SKUS.map((s) => [s, 0])),
  };
  if (dealer !== null) row.dealer = dealer;
  return row;
}

function clampDateRange(fromDate, toDate) {
  const now = localNowDate();
  const today = localTodayStr(now);
  let f = fromDate || toDate || today;
  let t = toDate || fromDate || today;
  if (t < f) [f, t] = [t, f];
  return { now, today, startDay: f, endDay: t, startIso: `${f}T00:00:00`, endIso: `${addDaysStr(t, 1)}T00:00:00` };
}

export async function handleReportDaily(db, fromDate, toDate) {
  const { now, today, startDay, endDay, startIso, endIso } = clampDateRange(fromDate, toDate);
  const autoAl = endDay < today || (endDay === today && now.getUTCHours() >= 16);

  const [rosterRes, dealerLocRes, alRes, pinsRes, reportsRes] = await db.batch([
    db.prepare(
      `SELECT id, employee_id, name, region, dealer, telegram_user_id, position
       FROM sa_list WHERE is_deleted = 0 AND is_active = 1`
    ),
    db.prepare(`SELECT region, dealer FROM dealer_locations`),
    db.prepare(
      `SELECT telegram_user_id, group_name, region, dealer, alert_pause_start, alert_paused_until, updated_at, created_at
       FROM sa_users WHERE group_id < 0 AND alert_paused_until IS NOT NULL AND alert_paused_until >= ?`
    ).bind(startIso),
    db.prepare(
      `SELECT telegram_user_id, name, group_name, region, dealer, province, district, commune
       FROM pin_history
       WHERE group_id < 0 AND pinned_at >= ? AND pinned_at < ?`
    ).bind(startIso, endIso),
    db.prepare(
      `SELECT id, telegram_user_id, name, group_id, group_name, submitted_at, media_group_id, caption
       FROM sale_photo_reports
       WHERE group_id < 0 AND submitted_at >= ? AND submitted_at < ?
       ORDER BY submitted_at ASC, id ASC`
    ).bind(startIso, endIso),
  ]);

  const regionBuckets = Object.fromEntries(REPORT_DAILY_REGIONS.map((r) => [r, emptyBucket(r)]));
  const dealerKeys = [...REPORT_DAILY_DEALERS];
  const dealerBuckets = {};
  for (const [r, d] of dealerKeys) dealerBuckets[`${r}|${d}`] = emptyBucket(r, d);

  const ensureDealer = (reg, dlr, groupName = "") => {
    const norm = normalizeDealerCode(dlr, groupName);
    if (!regionBuckets[reg] || !norm) return null;
    const k = `${reg}|${norm}`;
    return dealerBuckets[k] ? k : null;
  };

  const rosterScopeByTid = new Map();
  const saProfiles = new Map();
  const saKeyByTid = new Map();

  for (const r of rosterRes.results || []) {
    const reg = String(r.region || "").trim().toUpperCase();
    const dlr = String(r.dealer || "").trim().toUpperCase();
    const tid = Number(r.telegram_user_id || 0);
    if (tid > 0 && regionBuckets[reg]) rosterScopeByTid.set(tid, [reg, dlr]);
    const bKey = positionBucket(r.position);
    if (regionBuckets[reg]) regionBuckets[reg][bKey] += 1;
    const dk = ensureDealer(reg, dlr);
    if (dk) dealerBuckets[dk][bKey] += 1;

    const saK = tid > 0 ? `tid:${tid}` : `roster:${r.id}`;
    if (!saProfiles.has(saK)) {
      saProfiles.set(saK, {
        key: saK,
        telegram_id: tid > 0 ? String(tid) : "",
        employee_id: String(r.employee_id || "").trim(),
        name: String(r.name || "").trim() || (tid > 0 ? String(tid) : `SA #${r.id}`),
        region: reg,
        dealer: dlr,
        position: String(r.position || "SA").trim(),
        pins: 0,
        skus: Object.fromEntries(REPORT_DAILY_SKUS.map((s) => [s, 0])),
      });
    }
    if (tid > 0) saKeyByTid.set(tid, saK);
  }

  const ensureSa = (tid, name, reg, dlr) => {
    if (!tid || tid <= 0) return null;
    let saK = saKeyByTid.get(tid);
    if (!saK) {
      saK = `tid:${tid}`;
      saKeyByTid.set(tid, saK);
      saProfiles.set(saK, {
        key: saK,
        telegram_id: String(tid),
        employee_id: "",
        name: String(name || "").trim() || String(tid),
        region: reg,
        dealer: dlr,
        position: "SA",
        pins: 0,
        skus: Object.fromEntries(REPORT_DAILY_SKUS.map((s) => [s, 0])),
      });
    }
    return saK;
  };

  const alTidsRegion = new Map();
  const alTidsDealer = new Map();
  const manualAlTids = new Set();
  for (const u of alRes.results || []) {
    const pStart = u.alert_pause_start || u.updated_at || u.created_at || "";
    if (pStart && pStart >= endIso) continue;
    const tid = Number(u.telegram_user_id || 0);
    if (tid <= 0) continue;
    const fb = rosterScopeByTid.get(tid) || ["", ""];
    const code = groupCodeFromName(u.group_name);
    const reg = String(u.region || fb[0] || regionFromGroup(u.group_name) || (code ? code.split("-")[0] : "")).trim().toUpperCase();
    const dlr = String(u.dealer || fb[1] || (code && code.includes("-") ? code.split("-")[1] : "")).trim().toUpperCase();
    if (regionBuckets[reg]) {
      if (!alTidsRegion.has(reg)) alTidsRegion.set(reg, new Set());
      alTidsRegion.get(reg).add(tid);
      manualAlTids.add(tid);
    }
    const dk = ensureDealer(reg, dlr);
    if (dk) {
      if (!alTidsDealer.has(dk)) alTidsDealer.set(dk, new Set());
      alTidsDealer.get(dk).add(tid);
    }
  }

  const addSet = (map, k, v) => {
    let s = map.get(k);
    if (!s) {
      s = new Set();
      map.set(k, s);
    }
    s.add(v);
  };

  const activeTidsRegion = new Map();
  const activeTidsDealer = new Map();
  const districtsRegion = new Map();
  const districtsDealer = new Map();
  const communesRegion = new Map();
  const communesDealer = new Map();
  const districtsSa = new Map();
  const communesSa = new Map();
  const reportedOutletsRegion = new Map();
  const reportedOutletsDealer = new Map();
  const reportedOutletsSa = new Map();

  for (const p of pinsRes.results || []) {
    const tid = Number(p.telegram_user_id || 0);
    const fb = rosterScopeByTid.get(tid) || ["", ""];
    const code = groupCodeFromName(p.group_name);
    const reg = String(p.region || fb[0] || regionFromGroup(p.group_name) || (code ? code.split("-")[0] : "")).trim().toUpperCase();
    const dlr = String(p.dealer || fb[1] || (code && code.includes("-") ? code.split("-")[1] : "")).trim().toUpperCase();
    const prov = String(p.province || "").trim();
    const dist = String(p.district || "").trim();
    const comm = String(p.commune || "").trim();
    if (regionBuckets[reg]) {
      regionBuckets[reg].outlets_visit += 1;
      if (tid > 0) addSet(activeTidsRegion, reg, tid);
      if (dist) addSet(districtsRegion, reg, `${prov}|${dist}`);
      if (comm) addSet(communesRegion, reg, `${prov}|${dist}|${comm}`);
    }
    const dk = ensureDealer(reg, dlr);
    if (dk) {
      dealerBuckets[dk].outlets_visit += 1;
      if (tid > 0) addSet(activeTidsDealer, dk, tid);
      if (dist) addSet(districtsDealer, dk, `${prov}|${dist}`);
      if (comm) addSet(communesDealer, dk, `${prov}|${dist}|${comm}`);
    }
    const saK = ensureSa(tid, p.name, reg, dlr);
    if (saK) {
      saProfiles.get(saK).pins += 1;
      if (dist) addSet(districtsSa, saK, `${prov}|${dist}`);
      if (comm) addSet(communesSa, saK, `${prov}|${dist}|${comm}`);
    }
  }

  const seenOutletSkus = new Map();
  for (const rep of reportsRes.results || []) {
    const tid = Number(rep.telegram_user_id || 0);
    const fb = rosterScopeByTid.get(tid) || ["", ""];
    const code = groupCodeFromName(rep.group_name);
    const reg = String(fb[0] || regionFromGroup(rep.group_name) || (code ? code.split("-")[0] : "")).trim().toUpperCase();
    const dlr = String(fb[1] || (code && code.includes("-") ? code.split("-")[1] : "")).trim().toUpperCase();
    const dayStr = String(rep.submitted_at || "").slice(0, 10).replaceAll("-", "");
    const outletName = String(reportDetails(rep.caption)["outlet name"] || "").trim().toLowerCase().replace(/\s+/g, " ");
    let dedupKey;
    if (outletName) {
      dedupKey = `outlet|${tid}|${rep.group_id}|${dayStr}|${outletName}`;
    } else if (rep.media_group_id) {
      dedupKey = `mg|${tid}|${rep.group_id}|${rep.media_group_id}`;
    } else {
      const mb = String(rep.submitted_at || "").slice(0, 16);
      dedupKey = `cap|${tid}|${rep.group_id}|${mb}|${String(rep.caption || "").trim().slice(0, 120)}`;
    }
    const skus = extractPurchasedSkus(rep.caption);
    const saK = outletName || skus.size ? ensureSa(tid, rep.name, reg, dlr) : null;
    if (outletName || skus.size) {
      if (regionBuckets[reg]) {
        addSet(reportedOutletsRegion, reg, dedupKey);
        if (tid > 0) addSet(activeTidsRegion, reg, tid);
      }
      const dk = ensureDealer(reg, dlr);
      if (dk) {
        addSet(reportedOutletsDealer, dk, dedupKey);
        if (tid > 0) addSet(activeTidsDealer, dk, tid);
      }
      if (saK) addSet(reportedOutletsSa, saK, dedupKey);
    }
    if (!skus.size) continue;
    let seen = seenOutletSkus.get(dedupKey);
    if (!seen) {
      seen = new Set();
      seenOutletSkus.set(dedupKey, seen);
    }
    const dk = ensureDealer(reg, dlr);
    for (const sku of skus) {
      if (seen.has(sku)) continue;
      seen.add(sku);
      if (regionBuckets[reg]) regionBuckets[reg].skus[sku] += 1;
      if (dk) dealerBuckets[dk].skus[sku] += 1;
      if (saK) saProfiles.get(saK).skus[sku] += 1;
    }
  }

  const allDistricts = new Set();
  const allCommunes = new Set();
  const allActive = new Set();
  const allAl = new Set();
  const regionsOut = [];
  for (const reg of REPORT_DAILY_REGIONS) {
    const row = regionBuckets[reg];
    row.total_all_sa = row.sa + row.sa_ws + row.commando + row.sa_leader;
    row.active = activeTidsRegion.get(reg)?.size || 0;
    row.al = autoAl ? Math.max(0, row.total_all_sa - row.active) : alTidsRegion.get(reg)?.size || 0;
    row.district = districtsRegion.get(reg)?.size || 0;
    row.commune = communesRegion.get(reg)?.size || 0;
    row.outlets_visit = Math.max(row.outlets_visit, reportedOutletsRegion.get(reg)?.size || 0);
    row.avg_outlets_visit = row.active > 0 ? Math.round(row.outlets_visit / row.active) : 0;
    regionsOut.push(row);
    for (const x of districtsRegion.get(reg) || []) allDistricts.add(x);
    for (const x of communesRegion.get(reg) || []) allCommunes.add(x);
    for (const x of activeTidsRegion.get(reg) || []) allActive.add(x);
    for (const x of alTidsRegion.get(reg) || []) allAl.add(x);
  }

  const regionsTotal = emptyBucket("Grand Total");
  for (const row of regionsOut) {
    for (const f of ["total_all_sa", "sa", "sa_ws", "commando", "sa_leader", "outlets_visit"]) regionsTotal[f] += row[f];
    for (const sku of REPORT_DAILY_SKUS) regionsTotal.skus[sku] += row.skus[sku];
  }
  regionsTotal.active = allActive.size;
  regionsTotal.al = autoAl ? Math.max(0, regionsTotal.total_all_sa - regionsTotal.active) : allAl.size;
  regionsTotal.district = allDistricts.size;
  regionsTotal.commune = allCommunes.size;
  regionsTotal.avg_outlets_visit = regionsOut.reduce((s, r) => s + Math.round(r.avg_outlets_visit), 0);

  dealerKeys.sort((a, b) => (REGION_INDEX[a[0]] ?? 99) - (REGION_INDEX[b[0]] ?? 99) || a[1].localeCompare(b[1]));
  const dealersOut = [];
  for (const [r, d] of dealerKeys) {
    const dk = `${r}|${d}`;
    const row = dealerBuckets[dk];
    row.total_all_sa = row.sa + row.sa_ws + row.commando + row.sa_leader;
    row.active = activeTidsDealer.get(dk)?.size || 0;
    row.al = autoAl ? Math.max(0, row.total_all_sa - row.active) : alTidsDealer.get(dk)?.size || 0;
    row.district = districtsDealer.get(dk)?.size || 0;
    row.commune = communesDealer.get(dk)?.size || 0;
    row.outlets_visit = Math.max(row.outlets_visit, reportedOutletsDealer.get(dk)?.size || 0);
    row.avg_outlets_visit = row.active > 0 ? Math.round(row.outlets_visit / row.active) : 0;
    dealersOut.push(row);
  }

  const dealersTotal = emptyBucket("Grand Total", "");
  for (const row of dealersOut) {
    for (const f of ["total_all_sa", "sa", "sa_ws", "commando", "sa_leader", "outlets_visit"]) dealersTotal[f] += row[f];
    for (const sku of REPORT_DAILY_SKUS) dealersTotal.skus[sku] += row.skus[sku];
  }
  dealersTotal.active = allActive.size;
  dealersTotal.al = autoAl ? Math.max(0, dealersTotal.total_all_sa - dealersTotal.active) : allAl.size;
  dealersTotal.district = allDistricts.size;
  dealersTotal.commune = allCommunes.size;
  dealersTotal.avg_outlets_visit = dealersOut.reduce((s, r) => s + Math.round(r.avg_outlets_visit), 0);

  const individualsOut = [];
  for (const [saK, prof] of saProfiles.entries()) {
    const visits = Math.max(prof.pins, reportedOutletsSa.get(saK)?.size || 0);
    const tidInt = /^\d+$/.test(prof.telegram_id) ? Number(prof.telegram_id) : 0;
    const status = visits > 0 ? "Active" : autoAl || (tidInt > 0 && manualAlTids.has(tidInt)) ? "AL" : "Inactive";
    const totalSku = REPORT_DAILY_SKUS.reduce((s, k) => s + (prof.skus[k] || 0), 0);
    individualsOut.push({
      key: saK,
      telegram_id: prof.telegram_id,
      employee_id: prof.employee_id,
      name: prof.name,
      region: prof.region,
      dealer: prof.dealer,
      position: prof.position,
      status,
      district: districtsSa.get(saK)?.size || 0,
      commune: communesSa.get(saK)?.size || 0,
      outlets_visit: visits,
      total_sku: totalSku,
      skus: prof.skus,
    });
  }
  individualsOut.sort(
    (a, b) =>
      b.outlets_visit - a.outlets_visit ||
      b.total_sku - a.total_sku ||
      (REGION_INDEX[a.region] ?? 99) - (REGION_INDEX[b.region] ?? 99) ||
      a.dealer.localeCompare(b.dealer) ||
      a.name.localeCompare(b.name)
  );
  const individualsTotal = {
    region: "Grand Total",
    dealer: "",
    employee_id: "",
    name: `${individualsOut.length} SA`,
    position: "",
    status: `${individualsOut.filter((r) => r.status === "Active").length} Active`,
    sa_count: individualsOut.length,
    active_count: individualsOut.filter((r) => r.status === "Active").length,
    al_count: individualsOut.filter((r) => r.status === "AL").length,
    district: allDistricts.size,
    commune: allCommunes.size,
    outlets_visit: individualsOut.reduce((s, r) => s + r.outlets_visit, 0),
    total_sku: individualsOut.reduce((s, r) => s + r.total_sku, 0),
    skus: Object.fromEntries(REPORT_DAILY_SKUS.map((sku) => [sku, individualsOut.reduce((s, r) => s + (r.skus[sku] || 0), 0)])),
  };

  return {
    now: formatLocalISO(now),
    auto_al: autoAl,
    from_date: startDay,
    to_date: endDay,
    dealer_count: dealersOut.length,
    region_count: regionsOut.length,
    skus: REPORT_DAILY_SKUS,
    regions: regionsOut,
    regions_total: regionsTotal,
    dealers: dealersOut,
    dealers_total: dealersTotal,
    individuals: individualsOut,
    individuals_total: individualsTotal,
  };
}

export async function handleReportDailyExport(db, fromDate, toDate) {
  const data = await handleReportDaily(db, fromDate, toDate);
  const skus = data.skus;
  const dateText = data.from_date === data.to_date ? data.from_date : `${data.from_date} to ${data.to_date}`;
  const toRow = (r, withDealer) => [
    ...(withDealer ? [r.region, r.dealer || ""] : [r.region]),
    r.total_all_sa, r.sa, r.sa_ws, r.commando, r.sa_leader, r.al, r.active,
    r.district, r.commune, r.outlets_visit, Math.round(r.avg_outlets_visit || 0),
    ...skus.map((k) => r.skus[k] || 0),
  ];
  const xml = buildExcelXml([
    {
      name: "By Region",
      rows: [
        { style: "ttl", cells: [`Daily Sales Report (${dateText})`] },
        { style: "hdr", cells: ["REGION", "Total All SA", "SA", "SA WS", "Commando", "SA Leader", "AL", "Active", "District", "Commune", "# Outlets Visit", "Avg Outlets Visit", ...skus] },
        ...data.regions.map((r) => ({ cells: toRow(r, false) })),
        { style: "tot", cells: toRow(data.regions_total, false) },
      ],
    },
    {
      name: "By Dealer",
      rows: [
        { style: "ttl", cells: [`Daily Sales Report by Dealer (${dateText})`] },
        { style: "hdr", cells: ["REGION", "DEALER", "Total All SA", "SA", "SA WS", "Commando", "SA Leader", "AL", "Active", "District", "Commune", "# Outlets Visit", "Avg Outlets Visit", ...skus] },
        ...data.dealers.map((r) => ({ cells: toRow(r, true) })),
        { style: "tot", cells: toRow(data.dealers_total, true) },
      ],
    },
    {
      name: "By Individual SA",
      rows: [
        { style: "ttl", cells: [`Performance By Individual SA (${dateText})`] },
        { style: "hdr", cells: ["REGION", "DEALER", "EMP ID", "SA NAME", "POSITION", "STATUS", "District", "Commune", "# Outlets Visit", "Total SKU", ...skus] },
        ...data.individuals.map((r) => ({
          cells: [r.region, r.dealer, r.employee_id || "—", r.name, r.position, r.status, r.district, r.commune, r.outlets_visit, r.total_sku, ...skus.map((k) => r.skus[k] || 0)],
        })),
        {
          style: "tot",
          cells: ["Grand Total", "", "", data.individuals_total.name, "", data.individuals_total.status, data.individuals_total.district, data.individuals_total.commune, data.individuals_total.outlets_visit, data.individuals_total.total_sku, ...skus.map((k) => data.individuals_total.skus[k] || 0)],
        },
      ],
    },
  ]);
  return new Response(xml, {
    headers: {
      "Content-Type": "application/vnd.ms-excel; charset=utf-8",
      "Content-Disposition": `attachment; filename="daily-sales-report-${data.from_date}-to-${data.to_date}.xls"`,
    },
  });
}

export async function handleReportDailyProducts(db, fromDate, toDate) {
  const { now, startDay, endDay, startIso, endIso } = clampDateRange(fromDate, toDate);
  const [rosterRes, pinsRes, reportsRes] = await db.batch([
    db.prepare(`SELECT telegram_user_id, employee_id, name, region, dealer FROM sa_list WHERE is_deleted = 0 AND is_active = 1`),
    db.prepare(
      `SELECT telegram_user_id, COALESCE(event_at, pinned_at) AS ts, province, district, commune
       FROM pin_history
       WHERE group_id < 0 AND pinned_at >= ? AND pinned_at < ?
       ORDER BY pinned_at ASC`
    ).bind(startIso, endIso),
    db.prepare(
      `SELECT id, telegram_user_id, group_id, group_name, name, caption, media_group_id, submitted_at
       FROM sale_photo_reports
       WHERE group_id < 0 AND submitted_at >= ? AND submitted_at < ?
       ORDER BY submitted_at ASC, id ASC`
    ).bind(startIso, endIso),
  ]);

  const rosterByTid = new Map();
  for (const r of rosterRes.results || []) {
    const tid = Number(r.telegram_user_id || 0);
    if (tid > 0) {
      rosterByTid.set(tid, {
        employee_id: String(r.employee_id || "").trim(),
        name: String(r.name || "").trim(),
        region: String(r.region || "").trim().toUpperCase(),
        dealer: String(r.dealer || "").trim().toUpperCase(),
      });
    }
  }

  const pinsByUserDay = new Map();
  const pinVisitsByScope = new Map();
  for (const p of pinsRes.results || []) {
    const tid = Number(p.telegram_user_id || 0);
    const ts = String(p.ts || "");
    if (tid > 0 && ts) {
      const dayIso = ts.slice(0, 10);
      const prov = String(p.province || "").trim();
      const dist = String(p.district || "").trim();
      const comm = String(p.commune || "").trim();
      const k = `${tid}|${dayIso}`;
      if (!pinsByUserDay.has(k)) pinsByUserDay.set(k, []);
      pinsByUserDay.get(k).push([Date.parse(ts + "Z") || 0, prov, dist, comm]);
      const sk = `${tid}|${dayIso}|${dist}|${comm}`;
      pinVisitsByScope.set(sk, (pinVisitsByScope.get(sk) || 0) + 1);
    }
  }

  const resolveGeo = (tid, dayIso, tsStr) => {
    const list = pinsByUserDay.get(`${tid}|${dayIso}`);
    if (!list || !list.length) return ["", "", ""];
    const targetMs = Date.parse(String(tsStr || "") + "Z") || 0;
    let best = list[0];
    let bestDiff = Math.abs(list[0][0] - targetMs);
    for (const item of list) {
      const diff = Math.abs(item[0] - targetMs);
      if (diff < bestDiff) {
        best = item;
        bestDiff = diff;
      }
    }
    return [best[1], best[2], best[3]];
  };

  const seenSubs = new Set();
  const outletBuckets = new Map();
  for (const rep of reportsRes.results || []) {
    const qtyMap = extractProductQuantities(rep.caption);
    const entries = Object.entries(qtyMap);
    if (!entries.length) continue;
    const tid = Number(rep.telegram_user_id || 0);
    const gid = Number(rep.group_id || 0);
    const ts = String(rep.submitted_at || "");
    const dayIso = ts.slice(0, 10) || startDay;
    const subKey = rep.media_group_id
      ? `mg|${tid}|${gid}|${rep.media_group_id}`
      : `cap|${tid}|${gid}|${ts.slice(0, 16)}|${String(rep.caption || "").trim().slice(0, 160)}`;
    if (seenSubs.has(subKey)) continue;
    seenSubs.add(subKey);

    const totalCartons = entries.reduce((s, [, q]) => s + q, 0);
    if (totalCartons <= 0) continue;
    const purchaseOutlet = Math.min(1.0, totalCartons / 2.0);
    const details = reportDetails(rep.caption);
    const ri = rosterByTid.get(tid) || {};
    const code = groupCodeFromName(rep.group_name);
    const reg = String(ri.region || regionFromGroup(rep.group_name) || (code ? code.split("-")[0] : "")).trim().toUpperCase();
    const dlr = normalizeDealerCode(ri.dealer || details.dealer || (code && code.includes("-") ? code.split("-")[1] : ""), rep.group_name);
    const saName = ri.name || String(rep.name || "").trim() || String(tid);
    const saId = ri.employee_id || String(details.id || "").trim();
    const salesType = normalizeSalesType(details["outlet type"]);
    const [prov, dist, comm] = resolveGeo(tid, dayIso, ts);

    const oKey = `${reg}|${dlr}|${tid}|${saName}|${saId}|${dayIso}|${salesType}|${dist}|${comm}`;
    let ob = outletBuckets.get(oKey);
    if (!ob) {
      ob = {
        region: reg,
        dealer: dlr,
        telegram_id: tid > 0 ? String(tid) : "",
        sa_name: saName,
        sa_id: saId,
        selling_date: dayIso,
        sales_type: salesType,
        province: prov,
        district: dist,
        commune: comm,
        outlets_visit: pinVisitsByScope.get(`${tid}|${dayIso}|${dist}|${comm}`) || 0,
        purchase_outlet: 0,
        products: Object.fromEntries(PERFORMANCE_PRODUCTS.map((p) => [p, 0])),
        total: 0,
      };
      outletBuckets.set(oKey, ob);
    }
    if (!ob.outlets_visit) ob.outlets_visit = 1;
    ob.purchase_outlet += purchaseOutlet;
    for (const [pName, q] of entries) ob.products[pName] += q;
    ob.total += totalCartons;
  }

  const countOutlets = [...outletBuckets.values()].sort(
    (a, b) =>
      (REGION_INDEX[a.region] ?? 99) - (REGION_INDEX[b.region] ?? 99) ||
      a.dealer.localeCompare(b.dealer) ||
      a.sa_name.localeCompare(b.sa_name) ||
      a.selling_date.localeCompare(b.selling_date)
  );
  countOutlets.forEach((row, idx) => {
    row.no = idx + 1;
    row.outlets_visit = Number(row.outlets_visit || 0);
    row.purchase_outlet = cleanNum(row.purchase_outlet);
    row.total = cleanNum(row.total);
    for (const p of PERFORMANCE_PRODUCTS) row.products[p] = cleanNum(row.products[p]);
  });

  const countOutletsTotal = {
    outlets_visit: countOutlets.reduce((s, r) => s + Number(r.outlets_visit || 0), 0),
    purchase_outlet: cleanNum(countOutlets.reduce((s, r) => s + Number(r.purchase_outlet || 0), 0)),
    products: Object.fromEntries(PERFORMANCE_PRODUCTS.map((p) => [p, cleanNum(countOutlets.reduce((s, r) => s + Number(r.products[p] || 0), 0))])),
    total: cleanNum(countOutlets.reduce((s, r) => s + Number(r.total || 0), 0)),
  };

  return {
    now: formatLocalISO(now),
    from_date: startDay,
    to_date: endDay,
    total_communes_cambodia: 1652,
    products: PERFORMANCE_PRODUCTS,
    count_outlets: countOutlets,
    count_outlets_total: countOutletsTotal,
    by_commune: [],
    by_commune_total: { purchase_outlet: 0, products: {}, total: 0 },
  };
}

export async function handleReportDailyProductsExport(db, fromDate, toDate) {
  const data = await handleReportDailyProducts(db, fromDate, toDate);
  const prods = data.products;
  const dateText = data.from_date === data.to_date ? data.from_date : `${data.from_date} to ${data.to_date}`;
  const xml = buildExcelXml([
    {
      name: "Daily Report Count Outlet",
      rows: [
        { style: "ttl", cells: [`Daily Report Count Outlet (${dateText}) · 1 Carton = 0.5 Outlet · >=2 Cartons = 1 Outlet`] },
        { style: "hdr", cells: ["No", "Region", "Dealer", "SA TELEGRAM ID", "SA Name", "SA ID", "Selling Date", "Sales Type", "District", "Commune", "Purchase Outlet", ...prods, "Total"] },
        ...data.count_outlets.map((r) => ({
          cells: [r.no, r.region, r.dealer, r.telegram_id, r.sa_name, r.sa_id, r.selling_date, r.sales_type, r.district, r.commune, r.purchase_outlet, ...prods.map((p) => r.products[p] || 0), r.total],
        })),
        {
          style: "tot",
          cells: ["Grand Total", "", "", "", "", "", "", "", "", "", data.count_outlets_total.purchase_outlet, ...prods.map((p) => data.count_outlets_total.products[p] || 0), data.count_outlets_total.total],
        },
      ],
    },
  ]);
  return new Response(xml, {
    headers: {
      "Content-Type": "application/vnd.ms-excel; charset=utf-8",
      "Content-Disposition": `attachment; filename="performance-product-${data.from_date}-to-${data.to_date}.xls"`,
    },
  });
}

const MEM_ROUTE_PLAN = new Map();
async function loadRoutePlan(env, ym) {
  if (!env?.ASSETS_KV || !ym) return null;
  const hit = MEM_ROUTE_PLAN.get(ym);
  if (hit && Date.now() - hit.ts < 600000) return hit.data;
  const data = await env.ASSETS_KV.get(`_sa_route_plan_${ym}.json`, "json").catch(() => null);
  MEM_ROUTE_PLAN.set(ym, { ts: Date.now(), data: data || null });
  return data || null;
}

export function isWrongRoutePlan(routePlan, villageGrid, {employeeId, fallbackEmployeeId, at, commune, lat, lon}) {
    const empPlan = routePlan?.plans?.[employeeId] || routePlan?.plans?.[fallbackEmployeeId] || null;
    const dayNum = String(Number(String(at || "").slice(8, 10)) || "");
    const dayPlan = empPlan?.days?.[dayNum] || null;
    const plannedCommunes = Array.isArray(dayPlan?.c) ? dayPlan.c : [];
    const normComBase = (s) =>
      String(s || "")
        .trim()
        .toLowerCase()
        .replace(/\b(ti\s*(muoy|pir|bei|buon|pram|prammuoy)|[1-9])\b/g, "")
        .replace(/[^a-z0-9]+/g, "");
    const vInfo = findNearestVillage(villageGrid, lat, lon);
    const actualComm = normComBase(commune || vInfo?.commune_en);
    const rawPlanNorm = String(dayPlan?.raw || "").replace(/[\s\u200b]+/g, "");
    const vilKmNorm = String(vInfo?.village_km || "").replace(/[\s\u200b]+/g, "");
    const matchedByVillage = Boolean(vilKmNorm && vilKmNorm.length >= 2 && rawPlanNorm.includes(vilKmNorm));
    return Boolean(
      dayPlan &&
        !dayPlan.off &&
        !matchedByVillage &&
        plannedCommunes.length > 0 &&
        actualComm &&
        !plannedCommunes.some((c) => {
          const pc = normComBase(c);
          return pc === actualComm || (pc.length >= 4 && actualComm.length >= 4 && (pc.includes(actualComm) || actualComm.includes(pc)));
        })
    );
}

export async function handleLiveMap(db, day, fromDate, toDate, env = null) {
  const { now, startDay, endDay, startIso, endIso } = clampDateRange(fromDate || day, toDate || day);
  const planYm = String(endDay || startDay || "").slice(0, 7);
  const [routePlan, villageGrid, p516, batchRes] = await Promise.all([
    loadRoutePlan(env, planYm),
    loadVillageGrid(env),
    loadPriority516(env),
    db.batch([
      db.prepare(
        `SELECT id, telegram_user_id, group_id, group_name, name, username, lat, lon, map_link,
                COALESCE(event_at, pinned_at) AS at, outlet_name, reported_employee_id,
                region, dealer, province, district, commune, leg_km
         FROM pin_history
         WHERE group_id < 0 AND pinned_at >= ? AND pinned_at < ?
         ORDER BY pinned_at ASC, id ASC`
      ).bind(startIso, endIso),
      db.prepare(`SELECT region, dealer, lat, lon FROM dealer_locations ORDER BY region, dealer`),
      db.prepare(`SELECT telegram_user_id, employee_id, name, username, region, dealer, position FROM sa_list WHERE is_deleted = 0 AND is_active = 1`),
      db.prepare(
        `SELECT telegram_user_id, group_id, group_name, name, username, region, dealer, reason_text, voice_to_text
         FROM missing_sale_photo_alerts
         WHERE group_id < 0 AND window_end >= ? AND window_end < ?
         ORDER BY window_end ASC`
      ).bind(startIso, endIso),
      db.prepare(
        `SELECT telegram_user_id, group_name, submitted_at
         FROM sale_photo_reports
         WHERE group_id < 0 AND submitted_at >= ? AND submitted_at < ?`
      ).bind(startIso, endIso),
    ]),
  ]);
  const [pinsRes, dealersRes, rosterRes, alertsRes, repsRes] = batchRes;

  const rosterByTid = new Map();
  for (const r of rosterRes.results || []) {
    if (r.telegram_user_id) rosterByTid.set(Number(r.telegram_user_id), r);
  }
  const dealerMap = new Map();
  const dealers = (dealersRes.results || []).map((d) => {
    const reg = String(d.region || "").toUpperCase();
    const dlr = String(d.dealer || "").toUpperCase();
    dealerMap.set(`${reg}|${dlr}`, [Number(d.lat), Number(d.lon)]);
    return { region: reg, dealer: dlr, lat: Number(d.lat), lon: Number(d.lon) };
  });

  const repTimesByUser = new Map();
  const reportBuckets = new Map();
  for (const r of repsRes.results || []) {
    const uid = String(r.telegram_user_id || "");
    if (!uid) continue;
    const ms = Date.parse(String(r.submitted_at || "") + "Z") || 0;
    if (!repTimesByUser.has(uid)) repTimesByUser.set(uid, []);
    repTimesByUser.get(uid).push(ms);
    const ri = rosterByTid.get(Number(uid));
    const code = groupCodeFromName(r.group_name);
    const reg = String(ri?.region || regionFromGroup(r.group_name) || (code ? code.split("-")[0] : "")).toUpperCase();
    const dlr = String(ri?.dealer || (code && code.includes("-") ? code.split("-")[1] : "")).toUpperCase();
    const rk = `${uid}|${reg}|${dlr}`;
    if (!reportBuckets.has(rk)) {
      reportBuckets.set(rk, { employee_id: uid, name: ri?.name || "", username: ri?.username || "", region: reg, dealer: dlr, count: 0 });
    }
    reportBuckets.get(rk).count += 1;
  }

  const lastByUserDay = new Map();
  const seqByUserDay = new Map();
  const events = (pinsRes.results || []).map((p) => {
    const tid = Number(p.telegram_user_id || 0);
    const uid = String(tid || "");
    const ri = rosterByTid.get(tid);
    const code = groupCodeFromName(p.group_name);
    const reg = String(p.region || ri?.region || regionFromGroup(p.group_name) || (code ? code.split("-")[0] : "")).toUpperCase();
    const dlr = normalizeDealerCode(p.dealer || ri?.dealer || (code && code.includes("-") ? code.split("-")[1] : ""), p.group_name);
    const lat = Number(p.lat);
    const lon = Number(p.lon);
    const dayKey = `${uid}|${String(p.at || "").slice(0, 10)}`;
    const sequence = (seqByUserDay.get(dayKey) || 0) + 1;
    seqByUserDay.set(dayKey, sequence);

    let legKm = p.leg_km != null && Number(p.leg_km) > 0 ? Number(p.leg_km) : null;
    if (legKm === null) {
      const prev = lastByUserDay.get(dayKey) || dealerMap.get(`${reg}|${dlr}`);
      if (prev) legKm = Math.max(0.01, Math.round(haversineKm(prev[0], prev[1], lat, lon) * 100) / 100);
    }
    lastByUserDay.set(dayKey, [lat, lon]);

    const pinMs = Date.parse(String(p.at || "") + "Z") || 0;
    const repTimes = repTimesByUser.get(uid) || [];
    const isOutlet = Boolean(p.outlet_name) || repTimes.some((rms) => Math.abs(rms - pinMs) <= 1200 * 1000);
    const staffEmployeeId = String(p.reported_employee_id || "").trim() || String(ri?.employee_id || "").trim() || uid;
    const empPlan = routePlan?.plans?.[staffEmployeeId] || routePlan?.plans?.[String(ri?.employee_id || "").trim()] || null;
    const dayNum = String(Number(String(p.at || "").slice(8, 10)) || "");
    const dayPlan = empPlan?.days?.[dayNum] || null;
    const plannedCommunes = Array.isArray(dayPlan?.c) ? dayPlan.c : [];
    const normComBase = (s) =>
      String(s || "")
        .trim()
        .toLowerCase()
        .replace(/\b(ti\s*(muoy|pir|bei|buon|pram|prammuoy)|[1-9])\b/g, "")
        .replace(/[^a-z0-9]+/g, "");
    const vInfo = findNearestVillage(villageGrid, lat, lon);
    const actualComm = normComBase(p.commune || vInfo?.commune_en);
    const rawPlanNorm = String(dayPlan?.raw || "").replace(/[\s\u200b]+/g, "");
    const vilKmNorm = String(vInfo?.village_km || "").replace(/[\s\u200b]+/g, "");
    const matchedByVillage = Boolean(vilKmNorm && vilKmNorm.length >= 2 && rawPlanNorm.includes(vilKmNorm));
    const wrongPlan = Boolean(
      dayPlan &&
        !dayPlan.off &&
        !matchedByVillage &&
        plannedCommunes.length > 0 &&
        actualComm &&
        !plannedCommunes.some((c) => {
          const pc = normComBase(c);
          return pc === actualComm || (pc.length >= 4 && actualComm.length >= 4 && (pc.includes(actualComm) || actualComm.includes(pc)));
        })
    );

    const saRoleObj = p516?.sa_roles?.[staffEmployeeId] || p516?.sa_roles?.[String(ri?.employee_id || "").trim()] || null;
    const isCriticalSa =
      Boolean(saRoleObj?.crit) ||
      String(saRoleObj?.role || ri?.position || "")
        .trim()
        .toLowerCase() === "sa critical location";
    const resolvedCommune = String(p.commune || vInfo?.commune_en || "").trim();
    const hit516 = matchCommune516(p516, resolvedCommune, p.district);
    const wrongPlan516 = Boolean(isCriticalSa && resolvedCommune && !hit516);

    return {
      id: p.id,
      employee_id: uid,
      staff_employee_id: staffEmployeeId,
      name: p.name || ri?.name || uid,
      username: p.username || ri?.username || "",
      outlet_name: p.outlet_name || null,
      reported_employee_id: p.reported_employee_id || null,
      is_outlet: isOutlet,
      region: reg,
      dealer: dlr,
      group: canonicalDashboardGroupName(p.group_name || String(p.group_id || "")),
      province: p.province || null,
      district: p.district || null,
      commune: resolvedCommune || null,
      village: vInfo?.village || null,
      village_km: vInfo?.village_km || null,
      sa_role: saRoleObj?.role || ri?.position || "SA",
      is_critical_sa: isCriticalSa,
      in_516: Boolean(hit516),
      commune_grade: hit516?.grade || null,
      wrong_plan_516: wrongPlan516,
      lat,
      lon,
      at: p.at,
      outlet: sequence,
      leg_km: legKm,
      wrong_plan: isCriticalSa ? wrongPlan516 : false,
      planned_route: isCriticalSa ? "516 Priority Communes (SA Critical Location)" : null,
      planned_communes: isCriticalSa
        ? hit516
          ? [`${hit516.commune} (Grade ${hit516.grade})`]
          : resolvedCommune
          ? ["Outside 516 Communes"]
          : []
        : [],
    };
  });

  const reasons = {};
  const missBuckets = new Map();
  for (const a of alertsRes.results || []) {
    const uid = String(a.telegram_user_id || "");
    const ri = rosterByTid.get(Number(uid));
    const code = groupCodeFromName(a.group_name);
    const reg = String(a.region || regionFromGroup(a.group_name) || (code ? code.split("-")[0] : "") || ri?.region || "").toUpperCase();
    const dlr = String(a.dealer || (code && code.includes("-") ? code.split("-")[1] : "") || ri?.dealer || "").toUpperCase();
    const mk = `${uid}|${reg}|${dlr}`;
    if (!missBuckets.has(mk)) {
      missBuckets.set(mk, { employee_id: uid, name: a.name || ri?.name || "", username: a.username || ri?.username || "", region: reg, dealer: dlr, count: 0 });
    }
    missBuckets.get(mk).count += 1;
    const txt = String(a.reason_text || "").trim();
    if (txt) {
      if (!reasons[uid]) reasons[uid] = [];
      if (!reasons[uid].includes(txt)) reasons[uid].push(txt);
    }
  }

  return {
    day: endDay,
    from_date: startDay,
    to_date: endDay,
    now: formatLocalISO(now),
    reasons,
    reports: [...reportBuckets.values()],
    misses: [...missBuckets.values()],
    events,
    dealers,
  };
}

export async function handleRoadRoute(body) {
  const rawPts = Array.isArray(body?.points) ? body.points : [];
  if (rawPts.length < 2) return { available: false, legs_km: [], total_km: null, coordinates: [] };
  const pts = rawPts.map(([lat, lon]) => [Number(Number(lat).toFixed(5)), Number(Number(lon).toFixed(5))]);
  const allCoords = [];
  const allLegsKm = [];
  const chunkSize = 25;
  const osrmBases = [
    "https://router.project-osrm.org/route/v1/driving",
    "https://routing.openstreetmap.de/routed-car/route/v1/driving",
  ];

  const fetchOsrmChunk = async (chunk) => {
    const coordStr = chunk.map(([lat, lon]) => `${lon},${lat}`).join(";");
    for (const base of osrmBases) {
      try {
        const resp = await fetch(`${base}/${coordStr}?overview=full&geometries=geojson&steps=false`, {
          headers: { "User-Agent": "Dashboard-SA/1.0 (+https://dashboard-sa.dashboard-sa-kh.workers.dev)" },
          signal: AbortSignal.timeout(5000),
        });
        if (!resp.ok) continue;
        const payload = await resp.json();
        const route = payload?.routes?.[0];
        if (payload?.code === "Ok" && route) return route;
      } catch {
        // Try next OSRM endpoint or fallback
      }
    }
    return null;
  };

  let idx = 0;
  let usedOsrm = false;
  while (idx < pts.length - 1) {
    const chunk = pts.slice(idx, idx + chunkSize);
    const route = await fetchOsrmChunk(chunk);
    if (route) {
      usedOsrm = true;
      const segCoords = (route.geometry?.coordinates || []).map(([lon, lat]) => [Number(lat), Number(lon)]);
      if (allCoords.length && segCoords.length) allCoords.push(...segCoords.slice(1));
      else allCoords.push(...segCoords);
      (route.legs || []).forEach((leg, li) => {
        let km = Number(leg.distance || 0) / 1000;
        if (km < 0.01 && li + 1 < chunk.length) {
          km = Math.max(km, haversineKm(chunk[li][0], chunk[li][1], chunk[li + 1][0], chunk[li + 1][1]));
        }
        allLegsKm.push(Math.max(0.01, Math.round(km * 100) / 100));
      });
    } else {
      // Fallback: draw direct waypoint lineway and estimate road distance (1.25x Haversine)
      if (allCoords.length) allCoords.push(...chunk.slice(1));
      else allCoords.push(...chunk);
      for (let li = 0; li < chunk.length - 1; li++) {
        const km = haversineKm(chunk[li][0], chunk[li][1], chunk[li + 1][0], chunk[li + 1][1]) * 1.25;
        allLegsKm.push(Math.max(0.01, Math.round(km * 100) / 100));
      }
    }
    idx += chunkSize - 1;
  }
  return {
    available: true,
    source: usedOsrm ? "osrm" : "estimated",
    legs_km: allLegsKm,
    total_km: Math.round(allLegsKm.reduce((a, b) => a + b, 0) * 100) / 100,
    coordinates: allCoords,
  };
}

export async function handleAnalytics(db, days = 7, fromDate = null, toDate = null, env = null) {
  const now = localNowDate();
  const today = localTodayStr(now);
  let startDay;
  let endDay;
  if (fromDate || toDate) {
    startDay = fromDate || toDate;
    endDay = toDate || fromDate;
    if (endDay < startDay) [startDay, endDay] = [endDay, startDay];
  } else {
    endDay = today;
    startDay = addDaysStr(today, -(Math.max(1, Number(days || 7)) - 1));
  }
  const dates = [];
  for (let d = startDay; d <= endDay; d = addDaysStr(d, 1)) {
    dates.push(d);
    if (dates.length >= 31) break;
  }
  const startIso = `${dates[0]}T00:00:00`;
  const endIso = `${addDaysStr(dates[dates.length - 1], 1)}T00:00:00`;

  const [pinsRes, repsRes, alertsRes, rosterRes, alUsersRes] = await db.batch([
    db.prepare(
      `SELECT substr(COALESCE(event_at, pinned_at), 1, 10) AS d, group_name, region, dealer, telegram_user_id,
              reported_employee_id, commune, lat, lon, COUNT(*) AS n
       FROM pin_history WHERE group_id < 0 AND pinned_at >= ? AND pinned_at < ?
       GROUP BY d, group_name, region, dealer, telegram_user_id, reported_employee_id, commune, lat, lon`
    ).bind(startIso, endIso),
    db.prepare(
      `SELECT substr(submitted_at, 1, 10) AS d, group_name, COUNT(*) AS n
       FROM sale_photo_reports WHERE group_id < 0 AND submitted_at >= ? AND submitted_at < ?
       GROUP BY d, group_name`
    ).bind(startIso, endIso),
    db.prepare(
      `SELECT substr(missed_at, 1, 10) AS d, group_name, region, dealer,
              COUNT(*) AS n,
              SUM(CASE WHEN reason_text IS NOT NULL AND reason_text != '' THEN 1 ELSE 0 END) AS wr
       FROM missing_sale_photo_alerts WHERE group_id < 0 AND missed_at >= ? AND missed_at < ?
       GROUP BY d, group_name, region, dealer`
    ).bind(startIso, endIso),
    db.prepare(`SELECT telegram_user_id, employee_id, region, dealer FROM sa_list WHERE is_deleted = 0 AND is_active = 1`),
    db.prepare(
      `SELECT telegram_user_id, group_name, region, dealer, alert_pause_start, alert_paused_until
       FROM sa_users WHERE is_from_list = 1 AND alert_paused_until IS NOT NULL AND alert_paused_until >= ?`
    ).bind(startIso),

  ]);
  const months = [...new Set(dates.map(d => d.slice(0, 7)))];
  const plans = new Map(await Promise.all(months.map(async ym => [ym, await loadRoutePlan(env, ym)])));
  const villageGrid = [...plans.values()].some(Boolean) ? await loadVillageGrid(env) : null;
  const employeeIds = new Map((rosterRes.results || []).map(r => [Number(r.telegram_user_id), String(r.employee_id || '').trim()]));

  const series = Object.fromEntries(dates.map((d) => [d, { date: d, reports: 0, pins: 0, alerts: 0, al: 0, wrong_plan: 0, less_visit: 0, over_visit: 0 }]));
  const regional = new Map();
  const dailyScope = new Map();
  const ensureReg = (reg) => {
    if (!regional.has(reg)) {
      regional.set(reg, { region: reg, reports: 0, pins: 0, alerts: 0, al: 0, reasons: 0, written_reasons: 0, unwritten_reasons: 0 });
    }
    return regional.get(reg);
  };
  const ensureScope = (d, reg, dlr) => {
    const k = `${d}|${reg}|${dlr}`;
    if (!dailyScope.has(k)) dailyScope.set(k, { date: d, region: reg, dealer: dlr, checkin: 0, reports: 0, miss: 0, al: 0, wrong_plan: 0, less_visit: 0, over_visit: 0 });
    return dailyScope.get(k);
  };

  const rosterScopeCounts = new Map();
  const rosterByUid = new Map();
  for (const r of rosterRes.results || []) {
    const reg = String(r.region || "").toUpperCase();
    const dlr = String(r.dealer || "").toUpperCase();
    if (r.telegram_user_id) rosterByUid.set(Number(r.telegram_user_id), [reg, dlr]);
    if (reg) {
      const k = `${reg}|${dlr}`;
      rosterScopeCounts.set(k, (rosterScopeCounts.get(k) || 0) + 1);
    }
  }

  const resolveScope = (gname, rawReg, rawDlr, tid = null) => {
    const fb = tid && rosterByUid.get(Number(tid));
    const code = groupCodeFromName(gname);
    const reg = String(rawReg || fb?.[0] || regionFromGroup(gname) || (code ? code.split("-")[0] : "") || "Unassigned").toUpperCase();
    const dlr = String(rawDlr || fb?.[1] || (code && code.includes("-") ? code.split("-")[1] : "") || "").toUpperCase();
    return [reg, dlr];
  };

  const staffDays = new Map();
  const activeByDayScope = new Map();
  const uniqueVisitors = new Set();
  for (const r of pinsRes.results || []) {
    const [reg, dlr] = resolveScope(r.group_name, r.region, r.dealer, r.telegram_user_id);
    const n = Number(r.n || 0);
    if (series[r.d]) series[r.d].pins += n;
    ensureReg(reg).pins += n;
    ensureScope(r.d, reg, dlr).checkin += n;
    if (r.telegram_user_id && series[r.d]) {
      const key = `${r.d}|${r.telegram_user_id}|${reg}|${dlr}`;
      if (!staffDays.has(key)) staffDays.set(key, {date:r.d, reg, dlr, n:0});
      staffDays.get(key).n += n;
    }
    const ak = `${r.d}|${reg}|${dlr}`;
    if (!activeByDayScope.has(ak)) activeByDayScope.set(ak, new Set());
    if (r.telegram_user_id) {
      const uidNum = Number(r.telegram_user_id);
      activeByDayScope.get(ak).add(uidNum);
      uniqueVisitors.add(uidNum);
    }
  }

  for (const r of staffDays.values()) {
    const metric = r.n < 25 ? 'less_visit' : 'over_visit';
    series[r.date][metric] += 1;
    ensureScope(r.date, r.reg, r.dlr)[metric] += 1;
  }
  for (const r of pinsRes.results || []) {
    if (!series[r.d]) continue;
    const fallbackEmployeeId = employeeIds.get(Number(r.telegram_user_id)) || String(r.telegram_user_id || '');
    if (isWrongRoutePlan(plans.get(r.d.slice(0,7)), villageGrid, {
      employeeId: String(r.reported_employee_id || '').trim() || fallbackEmployeeId,
      fallbackEmployeeId, at: r.d, commune: r.commune, lat: Number(r.lat), lon: Number(r.lon)
    })) {
      const [reg,dlr] = resolveScope(r.group_name,r.region,r.dealer,r.telegram_user_id);
      const n = Number(r.n || 0);
      series[r.d].wrong_plan += n;
      ensureScope(r.d,reg,dlr).wrong_plan += n;
    }
  }

  for (const r of repsRes.results || []) {
    const [reg, dlr] = resolveScope(r.group_name, "", "");
    const n = Number(r.n || 0);
    if (series[r.d]) series[r.d].reports += n;
    ensureReg(reg).reports += n;
    ensureScope(r.d, reg, dlr).reports += n;
  }

  let writtenAlerts = 0;
  for (const r of alertsRes.results || []) {
    const [reg, dlr] = resolveScope(r.group_name, r.region, r.dealer);
    const n = Number(r.n || 0);
    const wr = Number(r.wr || 0);
    if (series[r.d]) series[r.d].alerts += n;
    const regRow = ensureReg(reg);
    regRow.alerts += n;
    regRow.reasons += wr;
    regRow.written_reasons += wr;
    writtenAlerts += wr;
    ensureScope(r.d, reg, dlr).miss += n;
  }

  // 16:00 PM Auto-AL rule
  const autoAlDates = new Set(dates.filter((d) => (d < today && series[d].pins > 0) || (d === today && now.getUTCHours() >= 16)));
  for (const d of autoAlDates) {
    for (const [scopeKey, totalCnt] of rosterScopeCounts.entries()) {
      const [reg, dlr] = scopeKey.split("|");
      const actCnt = activeByDayScope.get(`${d}|${reg}|${dlr}`)?.size || 0;
      const alCnt = Math.max(0, totalCnt - actCnt);
      if (alCnt <= 0) continue;
      series[d].al += alCnt;
      ensureReg(reg).al += alCnt;
      ensureScope(d, reg, dlr).al += alCnt;
    }
  }
  const manualDates = dates.filter((d) => !autoAlDates.has(d));
  if (manualDates.length) {
    for (const u of alUsersRes.results || []) {
      const [reg, dlr] = resolveScope(u.group_name, u.region, u.dealer, u.telegram_user_id);
      for (const d of manualDates) {
        const dStart = `${d}T00:00:00`;
        const dEnd = `${addDaysStr(d, 1)}T00:00:00`;
        if (u.alert_paused_until >= dStart && (!u.alert_pause_start || u.alert_pause_start < dEnd)) {
          series[d].al += 1;
          ensureReg(reg).al += 1;
          ensureScope(d, reg, dlr).al += 1;
        }
      }
    }
  }

  let totalAlerts = 0;
  for (const row of regional.values()) {
    row.unwritten_reasons = Math.max(0, row.alerts - row.written_reasons);
    totalAlerts += row.alerts;
  }

  return {
    schema_version: 2,
    visit_threshold: 25,
    visit_unit: "employee-days with check-ins (per region/dealer)",
    wrong_plan_available: [...plans.values()].some(Boolean),
    wrong_plan_missing_months: months.filter(ym => !plans.get(ym)),
    series: Object.values(series),
    previous: {},
    regional: [...regional.values()].sort((a, b) => a.region.localeCompare(b.region)),
    daily_scope: [...dailyScope.values()].sort((a, b) => a.date.localeCompare(b.date) || a.region.localeCompare(b.region) || a.dealer.localeCompare(b.dealer)),
    visitors: uniqueVisitors.size,
    written_alerts: writtenAlerts,
    unwritten_alerts: Math.max(0, totalAlerts - writtenAlerts),
    from_date: dates[0],
    to_date: dates[dates.length - 1],
  };
}

export async function handleActivity(db, days = 7, kind = "all", page = 1, size = 10, fromDate = null, toDate = null) {
  const { startIso, endIso } = clampDateRange(
    fromDate || addDaysStr(localTodayStr(), -(Math.max(1, Number(days || 7)) - 1)),
    toDate || localTodayStr()
  );
  const pageNum = Math.max(1, Number(page) || 1);
  const sizeNum = Math.min(100, Math.max(1, Number(size) || 10));
  const offset = (pageNum - 1) * sizeNum;
  const branchLimit = offset + sizeNum + 1;

  const parts = [];
  const binds = [];
  if (kind === "all" || kind === "reports") {
    parts.push(
      `SELECT * FROM (SELECT id, 'reports' AS kind, submitted_at AS at, telegram_user_id AS telegram_id, name, group_name, group_id, caption AS reason FROM sale_photo_reports WHERE submitted_at >= ? AND submitted_at < ? ORDER BY submitted_at DESC, id DESC LIMIT ?)`
    );
    binds.push(startIso, endIso, branchLimit);
  }
  if (kind === "all" || kind === "pins") {
    parts.push(
      `SELECT * FROM (SELECT id, 'pins' AS kind, COALESCE(event_at, pinned_at) AS at, telegram_user_id AS telegram_id, name, group_name, group_id, NULL AS reason FROM pin_history WHERE pinned_at >= ? AND pinned_at < ? ORDER BY pinned_at DESC, id DESC LIMIT ?)`
    );
    binds.push(startIso, endIso, branchLimit);
  }
  if (kind === "all" || kind === "alerts") {
    parts.push(
      `SELECT * FROM (SELECT id, 'alerts' AS kind, missed_at AS at, telegram_user_id AS telegram_id, name, group_name, group_id, reason_text AS reason FROM missing_sale_photo_alerts WHERE missed_at >= ? AND missed_at < ? ORDER BY missed_at DESC, id DESC LIMIT ?)`
    );
    binds.push(startIso, endIso, branchLimit);
  }
  const unionSql = parts.join(" UNION ALL ");
  const rowsRes = await db
    .prepare(`SELECT * FROM (${unionSql}) ORDER BY at DESC, kind ASC, id DESC LIMIT ? OFFSET ?`)
    .bind(...binds, sizeNum + 1, offset)
    .all();
  const rawRows = rowsRes.results || [];
  const hasMore = rawRows.length > sizeNum;
  const pageRows = hasMore ? rawRows.slice(0, sizeNum) : rawRows;
  const total = offset + pageRows.length + (hasMore ? sizeNum : 0);
  const events = pageRows.map((row) => {
    let detail = row.kind === "alerts" ? row.reason || "Awaiting reason" : row.kind === "pins" ? "Location received" : "Report received";
    if (row.kind === "reports" && row.reason) {
      const f = reportDetails(row.reason);
      const summary = ["outlet name", "outlet type", "dealer", "id"].map((k) => f[k]).filter(Boolean).join(" · ");
      if (summary) detail = summary;
    }
    return {
      id: `${row.kind}-${row.id}`,
      kind: row.kind,
      at: row.at,
      name: row.name,
      telegram_id: String(row.telegram_id || ""),
      group: row.group_name || String(row.group_id || ""),
      region: regionFromGroup(row.group_name),
      detail,
    };
  });
  return { total, page: pageNum, size: sizeNum, events };
}

export async function handleMissingReport(db, fromDate, toDate) {
  const { startDay, endDay, startIso, endIso } = clampDateRange(fromDate, toDate);
  const [alertsRes, rosterRes, visitsRes, regCtrlRes, grpCtrlRes] = await db.batch([
    db.prepare(
      `SELECT id, telegram_user_id, group_id, group_name, name, username, region, dealer, position,
              missed_at, reason_text, voice_to_text
       FROM missing_sale_photo_alerts
       WHERE group_id < 0 AND missed_at >= ? AND missed_at < ?
       ORDER BY missed_at DESC, id DESC`
    ).bind(startIso, endIso),
    db.prepare(`SELECT telegram_user_id, employee_id, name, region, dealer, position, controller FROM sa_list WHERE is_deleted = 0 AND is_active = 1`),
    db.prepare(
      `SELECT telegram_user_id, group_id, MAX(group_name) AS group_name, MAX(name) AS name,
              MAX(username) AS username, MAX(region) AS region, MAX(dealer) AS dealer, COUNT(*) AS visits
       FROM pin_history WHERE group_id < 0 AND pinned_at >= ? AND pinned_at < ?
       GROUP BY telegram_user_id, group_id`
    ).bind(startIso, endIso),
    db.prepare(`SELECT region, name FROM regional_controllers`),
    db.prepare(`SELECT group_code, name FROM controller_group_assignments`),
  ]);

  const regCtrlMap = new Map((regCtrlRes?.results || []).map((r) => [String(r.region || "").toUpperCase(), r.name || ""]));
  const grpCtrlMap = new Map();
  for (const c of grpCtrlRes?.results || []) {
    const k = String(c.group_code || "").trim().toUpperCase();
    if (!k) continue;
    grpCtrlMap.set(k, grpCtrlMap.has(k) ? `${grpCtrlMap.get(k)}, ${c.name}` : c.name);
  }
  const rosterByTid = new Map();
  for (const r of rosterRes.results || []) {
    if (r.telegram_user_id) rosterByTid.set(Number(r.telegram_user_id), r);
  }
  const byUser = new Map();
  function getRow(a) {
    const tid = Number(a.telegram_user_id || 0);
    const ri = rosterByTid.get(tid);
    const key = `${tid}|${a.group_id}`;
    if (!byUser.has(key)) {
      const regVal = String(a.region || ri?.region || regionFromGroup(a.group_name) || "").toUpperCase();
      const dlrVal = normalizeDealerCode(a.dealer || ri?.dealer || "", a.group_name);
      const ctrlVal =
        grpCtrlMap.get(dlrVal) ||
        grpCtrlMap.get(String(a.group_name || "").trim().toUpperCase()) ||
        regCtrlMap.get(regVal) ||
        ri?.controller ||
        "";
      byUser.set(key, {
        telegram_id: String(tid || ""),
        employee_id: ri?.employee_id || "",
        name: ri?.name || a.name || "",
        username: a.username || "",
        group_id: String(a.group_id || ""),
        group: a.group_name || "",
        region: regVal,
        dealer: dlrVal,
        position: a.position || ri?.position || "SA",
        controller: ctrlVal,
        total_visit: 0,
        total_miss: 0,
        written_count: 0,
        unwritten_count: 0,
        reasons: [],
        last_missed_at: a.missed_at ?? null,
      });
    }
    return byUser.get(key);
  }

  for (const a of alertsRes.results || []) {
    const item = getRow(a);
    item.total_miss += 1;
    const reason = String(a.reason_text || "").trim() || String(a.voice_to_text || "").trim();
    if (reason) {
      item.written_count += 1;
      if (!item.reasons.includes(reason)) item.reasons.push(reason);
    } else {
      item.unwritten_count += 1;
    }
  }
  for (const visit of visitsRes.results || []) {
    getRow(visit).total_visit = Number(visit.visits);
  }
  const rows = [...byUser.values()]
    .sort((a, b) => b.total_miss - a.total_miss || a.name.localeCompare(b.name))
    .map(row => ({ ...row, miss_count: row.total_miss }));
  return {
    from_date: startDay,
    to_date: endDay,
    total_missing: rows.reduce((s, r) => s + r.total_miss, 0),
    total_written: rows.reduce((s, r) => s + r.written_count, 0),
    total_unwritten: rows.reduce((s, r) => s + r.unwritten_count, 0),
    rows,
  };
}
