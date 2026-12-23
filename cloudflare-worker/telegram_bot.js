// cloudflare-worker/telegram_bot.js
// Native Cloudflare Workers Telegram Webhook Bot + 20-minute Missing-Report Cron Engine (100% D1, zero Render).

import { handleApproveCallback } from "./api_auth.js";
import { handleCrudMutation } from "./api_workspace.js";
import { extractTelegramVoice, transcribeTelegramVoice } from "./voice_stt.js";
import {
  GLOBAL_MANAGEMENT_USER_IDS,
  addDaysStr,
  findNearestVillage,
  formatLocalISO,
  groupCodeFromName,
  haversineKm,
  isControlGroup,
  loadPriority516,
  loadVillageGrid,
  matchCommune516,
  localNowDate,
  localTodayStr,
  looksLikeSaleForm,
  normalizeDealerCode,
  pad2,
  regionFromGroup,
  reportDetails,
} from "./helpers.js";

async function tgCall(env, method, payload) {
  if (!env.TELEGRAM_BOT_TOKEN) return null;
  const resp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return resp.json().catch(() => null);
}

function getWindowBounds(d) {
  const min = d.getUTCMinutes();
  const bucket = Math.floor(min / 20) * 20;
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), bucket, 0));
  const end = new Date(start.getTime() + 20 * 60 * 1000);
  return [formatLocalISO(start), formatLocalISO(end)];
}

const MEM_GEO = new Map();
const MEM_SEEN_GU = new Map();
const MEM_SEEN_GROUP = new Map();
const MEM_TG_UPD = new Set();
const MEM_TG_MSG = new Map();
const MEM_TG_ALBUM = new Set();
const MEM_PREV_PIN = new Map();
const MEM_SA_PIN_UPD = new Map();
const MEM_MISSED_TODAY = new Set();
const MEM_WRONG_PLAN_SENT = new Set();
const MEM_TG_ROUTE_PLAN = new Map();

async function getTgRoutePlan(env, ym) {
  if (!env?.ASSETS_KV || !ym) return null;
  const hit = MEM_TG_ROUTE_PLAN.get(ym);
  if (hit && Date.now() - hit.ts < 600000) return hit.data;
  const data = await env.ASSETS_KV.get(`_sa_route_plan_${ym}.json`, "json").catch(() => null);
  MEM_TG_ROUTE_PLAN.set(ym, { ts: Date.now(), data: data || null });
  return data || null;
}

async function enqueueKvFallback(env, kind, rec) {
  if (env.RECOVERY_REPLAY) throw new Error("Recovery replay deferred until D1 accepts writes");
  if (!env?.ASSETS_KV) throw new Error("Recovery storage is unavailable");
  const identity = kind === "update" ? rec.update.update_id
    : kind === "rep" ? `${rec.gid}:${rec.tid}:${rec.msgIdNum}`
    : `${rec.gid}:${rec.tid}:${rec.updateId || rec.nowIso}`;
  if (identity == null) throw new Error("Recovery record has no stable identity");
  const key = `_d1_q:${kind}:${identity}`;
  await env.ASSETS_KV.put(key, JSON.stringify(rec), { expirationTtl: 86400 * 7 });
}

async function replayKvQueueToD1(db, env) {
  if (!env?.ASSETS_KV || !db) return 0;
  try {
    const listed = await env.ASSETS_KV.list({ prefix: "_d1_q:", limit: 40 });
    const keys = listed?.keys || [];
    if (!keys.length) return 0;
    let replayed = 0;
    for (const k of keys) {
      const rec = await env.ASSETS_KV.get(k.name, "json").catch(() => null);
      if (!rec) continue;
      if (k.name.startsWith("_d1_q:pin:")) {
        await db
          .prepare(
            `INSERT INTO pin_history
             (telegram_user_id, group_id, group_name, name, username, lat, lon, map_link, pinned_at, event_at, outlet_name, reported_employee_id, telegram_update_id, region, dealer, province, district, commune, geo_checked, leg_km, window_start, window_end)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?
              WHERE NOT EXISTS (
                SELECT 1 FROM pin_history WHERE group_id = ? AND telegram_user_id = ?
                  AND (telegram_update_id = ? OR (telegram_update_id IS NULL AND pinned_at = ? AND lat = ? AND lon = ?))
              )`
          )
          .bind(
            rec.tid, rec.gid, rec.gname, rec.fullName, rec.uname, rec.lat, rec.lon, rec.map_link,
            rec.nowIso, rec.nowIso, rec.outlet_name, rec.reported_emp, rec.updateId,
            rec.region, rec.dealer, rec.prov, rec.dist, rec.comm, rec.legKm || 0.01,
            rec.winStart, rec.winEnd, rec.gid, rec.tid, rec.updateId ?? null, rec.nowIso, rec.lat, rec.lon
          )
          .run();
      } else if (k.name.startsWith("_d1_q:rep:")) {
        await db
          .prepare(
            `INSERT INTO sale_photo_reports
             (telegram_user_id, group_id, group_name, name, username, caption, media_group_id, reply_lat, reply_lon, reply_map_link, telegram_message_id, replied_message_id, submitted_at, window_start, window_end)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE NOT EXISTS (SELECT 1 FROM sale_photo_reports WHERE group_id = ? AND telegram_user_id = ? AND telegram_message_id = ?)`
          )
          .bind(
            rec.tid, rec.gid, rec.gname, rec.fullName, rec.uname, rec.caption, rec.mgid,
            rec.rLat, rec.rLon, rec.map_link, rec.msgIdNum, rec.replyId,
            rec.nowIso, rec.winStart, rec.winEnd, rec.gid, rec.tid, rec.msgIdNum
          )
          .run();
      } else if (k.name.startsWith("_d1_q:update:")) {
        const headers = { "Content-Type": "application/json" };
        if (env.TELEGRAM_WEBHOOK_SECRET) headers["X-Telegram-Bot-Api-Secret-Token"] = env.TELEGRAM_WEBHOOK_SECRET;
        const request = new Request("https://recovery.invalid/telegram/webhook", {
          method: "POST", headers, body: JSON.stringify(rec.update),
        });
        const response = await ingestTelegramWebhook(request, db, {
          ...env, RECOVERY_REPLAY: true, RECOVERY_REASON: Boolean(rec.recoverReason),
        });
        if (!response.ok) throw new Error("Recovered Telegram update was rejected");
      } else if (k.name.startsWith("_d1_q:crud:")) {
        const fakeUrl = new URL(`https://dashboard-sa.dashboard-sa-kh.workers.dev${rec.path}${rec.search || ""}`);
        const fakeReq = new Request(fakeUrl.toString(), {
          method: rec.method || "POST",
          headers: { "Content-Type": "application/json" },
          body: rec.method !== "GET" && rec.method !== "DELETE" ? rec.body || "{}" : undefined,
        });
        const response = await handleCrudMutation(fakeReq, fakeUrl, db, env);
        if (!response?.ok) throw new Error("Deferred dashboard operation was rejected");
      } else {
        continue;
      }
      await env.ASSETS_KV.delete(k.name);
      replayed += 1;
    }
    return replayed;
  } catch (error) {
    console.warn(JSON.stringify({
      component: "d1_recovery", status: "deferred",
      cause: /quota|daily.*limit|exceeded/i.test(String(error?.message || error)) ? "quota" : "storage_or_record",
    }));
    return 0;
  }
}

function capMap(m, max = 3000) {
  if (m.size > max) m.clear();
}

let MEM_KH_CENTROIDS = null;

async function resolveGeoFromD1(db, env, lat, lon) {
  const geoKey = `${lat.toFixed(3)}:${lon.toFixed(3)}`;
  const cached = MEM_GEO.get(geoKey);
  if (cached) return cached;

  // 1. Exact nearest Cambodia commune centroid from KV _kh_centroids.json (1,633 communes, 0 D1 reads!)
  if (!MEM_KH_CENTROIDS && env?.ASSETS_KV) {
    const loaded = await env.ASSETS_KV.get("_kh_centroids.json", "json").catch(() => null);
    if (Array.isArray(loaded) && loaded.length > 100) MEM_KH_CENTROIDS = loaded;
  }
  if (MEM_KH_CENTROIDS) {
    let best = null;
    let bestD2 = Infinity;
    for (let i = 0; i < MEM_KH_CENTROIDS.length; i++) {
      const r = MEM_KH_CENTROIDS[i];
      const dLat = r[0] - lat;
      const dLon = r[1] - lon;
      const d2 = dLat * dLat + dLon * dLon;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = r;
      }
    }
    if (best && bestD2 < 1.0) {
      const out = [best[2] || "", best[3] || "", best[4] || ""];
      capMap(MEM_GEO, 2000);
      MEM_GEO.set(geoKey, out);
      return out;
    }
  }

  // 2. Tight nearest-neighbor D1 fallback only if KV centroids unavailable
  const row = await db
    .prepare(
      `SELECT province, district, commune FROM pin_history
       WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
         AND province IS NOT NULL AND province != ''
       ORDER BY ((lat - ?) * (lat - ?) + (lon - ?) * (lon - ?)) ASC
       LIMIT 1`
    )
    .bind(lat - 0.05, lat + 0.05, lon - 0.05, lon + 0.05, lat, lat, lon, lon)
    .first();
  const out = row ? [row.province || "", row.district || "", row.commune || ""] : ["", "", ""];
  if (row) {
    capMap(MEM_GEO, 2000);
    MEM_GEO.set(geoKey, out);
  }
  return out;
}

async function ensureGroupAndUser(db, env, chat, sender, nowIso) {
  const gid = Number(chat.id);
  const gname = String(chat.title || chat.id);
  const tid = Number(sender.id);
  const fullName = [sender.first_name, sender.last_name].filter(Boolean).join(" ").trim() || sender.username || String(tid);
  const uname = sender.username || null;
  const sig = `${gname}|${fullName}|${uname || ""}`;
  const guKey = `${gid}:${tid}`;

  const cached = MEM_SEEN_GU.get(guKey);
  if (cached && cached.sig === sig && cached.saUserId && Date.now() - cached.ts < 6 * 3600 * 1000) {
    return { saUserId: cached.saUserId, region: cached.region || regionFromGroup(gname), dealer: cached.dealer || "" };
  }

  if (!isControlGroup(gid, gname) && MEM_SEEN_GROUP.get(gid) !== gname) {
    await db
      .prepare(
        `INSERT INTO telegram_groups (group_id, group_name, is_active, created_at, updated_at)
         VALUES (?, ?, 1, ?, ?)
         ON CONFLICT(group_id) DO UPDATE SET group_name = excluded.group_name, updated_at = excluded.updated_at WHERE telegram_groups.group_name != excluded.group_name`
      )
      .bind(gid, gname, nowIso, nowIso)
      .run();
    capMap(MEM_SEEN_GROUP, 500);
    MEM_SEEN_GROUP.set(gid, gname);
  }

  const existing = await db
    .prepare(`SELECT "Id" AS id, "Name" AS name, "Username" AS uname, group_name, region, dealer FROM sa_users WHERE telegram_user_id = ? AND group_id = ?`)
    .bind(tid, gid)
    .first();
  if (existing) {
    if (existing.name !== fullName || (uname && existing.uname !== uname) || existing.group_name !== gname) {
      await db
        .prepare(`UPDATE sa_users SET "Name" = ?, "Username" = COALESCE(?, "Username"), group_name = ?, updated_at = ? WHERE "Id" = ?`)
        .bind(fullName, uname, gname, nowIso, existing.id)
        .run();
    }
    const out = { saUserId: existing.id, region: existing.region || regionFromGroup(gname), dealer: existing.dealer || "" };
    capMap(MEM_SEEN_GU, 2000);
    MEM_SEEN_GU.set(guKey, { sig, ts: Date.now(), ...out });
    return out;
  }

  const roster = await db
    .prepare(`SELECT region, dealer, position, working_time, name FROM sa_list WHERE telegram_user_id = ? AND is_deleted = 0 LIMIT 1`)
    .bind(tid)
    .first();
  const code = groupCodeFromName(gname);
  const reg = String(roster?.region || regionFromGroup(gname) || (code ? code.split("-")[0] : "")).toUpperCase();
  const dlr = String(roster?.dealer || (code && code.includes("-") ? code.split("-")[1] : "")).toUpperCase();

  const ins = await db
    .prepare(
      `INSERT INTO sa_users (telegram_user_id, group_id, group_name, "Name", "Username", official_name, region, dealer, position, working_time, is_from_list, source_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'excel', ?, ?)`
    )
    .bind(tid, gid, gname, fullName, uname, roster?.name || null, reg || null, dlr || null, roster?.position || "SA", roster?.working_time || "7:00am-5:00pm", roster ? 1 : 0, nowIso, nowIso)
    .run();
  return { saUserId: ins.meta?.last_row_id || null, region: reg, dealer: dlr };
}

function fmtCount(n, unit = "") {
  const v = Number(n || 0);
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M${unit}`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k${unit}`;
  return `${v}${unit}`;
}

async function getD1UsageStats(db, env, sizeAfterBytes = 0, fallbackRows = 1) {
  const utcToday = new Date().toISOString().slice(0, 10);
  let rowsRead = 0;
  let rowsWritten = 0;
  let totalMb = sizeAfterBytes > 0 ? sizeAfterBytes / (1024 * 1024) : fallbackRows * 0.00105;
  let meteredKbMo = totalMb * 1024;

  // 1. Check in-KV accumulated D1 meta counters for today
  if (env.ASSETS_KV) {
    const raw = await env.ASSETS_KV.get(`_d1_usage:${utcToday}`, "json").catch(() => null);
    if (raw) {
      rowsRead = Number(raw.rowsRead || 0);
      rowsWritten = Number(raw.rowsWritten || 0);
    }
  }

  // 2. If CF_API_TOKEN is configured, fetch exact account-wide Cloudflare GraphQL D1 metrics
  if (env.CF_API_TOKEN && env.CF_ACCOUNT_ID) {
    try {
      const gql = `query($acc: String!, $db: String!, $d: Date!) {
        viewer {
          accounts(filter: { accountTag: $acc }) {
            d1AnalyticsAdaptiveGroups(limit: 1, filter: { databaseId: $db, date: $d }) {
              sum { rowsRead rowsWritten }
            }
            d1StorageAdaptiveGroups(limit: 1, filter: { databaseId: $db, date: $d }) {
              max { databaseSizeBytes }
            }
          }
        }
      }`;
      const gResp = await fetch("https://api.cloudflare.com/client/v4/graphql", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.CF_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: gql,
          variables: { acc: env.CF_ACCOUNT_ID, db: env.CF_D1_ID || "1fcc3e84-c6a4-4fb5-b5f4-952aeecea7d2", d: utcToday },
        }),
      });
      const gJson = await gResp.json().catch(() => null);
      const accData = gJson?.data?.viewer?.accounts?.[0];
      const sum = accData?.d1AnalyticsAdaptiveGroups?.[0]?.sum;
      const st = accData?.d1StorageAdaptiveGroups?.[0]?.max;
      if (sum) {
        rowsRead = Math.max(rowsRead, Number(sum.rowsRead || 0));
        rowsWritten = Math.max(rowsWritten, Number(sum.rowsWritten || 0));
      }
      if (st?.databaseSizeBytes) {
        totalMb = Number(st.databaseSizeBytes) / (1024 * 1024);
        meteredKbMo = totalMb * 1024;
      }
    } catch {
      // Ignore GraphQL errors and use KV/meta fallback
    }
  }

  const readPct = Math.min(999, (rowsRead / 5_000_000) * 100);
  const writePct = Math.min(999, (rowsWritten / 100_000) * 100);
  const storagePct = Math.min(100, (totalMb / 5000.0) * 100);
  return {
    totalDatabases: 1,
    maxDatabases: 10,
    rowsRead,
    rowsWritten,
    readPct,
    writePct,
    totalMb,
    storagePct,
    meteredKbMo,
  };
}

async function runHermesD1Guard(db, env, usage) {
  if (!env.ASSETS_KV) return [];
  const actions = [];
  const utcToday = new Date().toISOString().slice(0, 10);

  if (usage.readPct >= 80) {
    await env.ASSETS_KV.put("_hermes:high_read_mode", "1", { expirationTtl: 3600 }).catch(() => {});
    actions.push(`Rows Read ${usage.readPct.toFixed(1)}% (>=80%) -> Enabled 5-min Aggressive Edge Cache`);
  }
  if (usage.writePct >= 80) {
    await env.ASSETS_KV.put("_hermes:high_write_mode", "1", { expirationTtl: 3600 }).catch(() => {});
    actions.push(`Rows Written ${usage.writePct.toFixed(1)}% (>=80%) -> Enabled Write-Saver Mode`);
  }
  if (usage.storagePct >= 80) {
    const cutoff = `${addDaysStr(localTodayStr(), -30)}T00:00:00`;
    const [mRes, vRes] = await db.batch([
      db.prepare(`DELETE FROM missing_sale_photo_alerts WHERE missed_at < ?`).bind(cutoff),
      db.prepare(`DELETE FROM voice_reason_history WHERE received_at < ?`).bind(cutoff),
    ]);
    const purged = (mRes.meta?.changes || 0) + (vRes.meta?.changes || 0);
    actions.push(`Storage ${usage.storagePct.toFixed(1)}% (>=80%) -> Auto-purged ${purged} old log rows (>30d)`);
  }

  if (actions.length) {
    const dedupeKey = `_hermes:d1_alert:${utcToday}:${Math.floor(Date.now() / (2 * 3600 * 1000))}`;
    const already = await env.ASSETS_KV.get(dedupeKey).catch(() => null);
    if (!already) {
      await env.ASSETS_KV.put(dedupeKey, "1", { expirationTtl: 7200 }).catch(() => {});
      await sendHermesAlert(db, env, "d1_quota_guard", actions.join(" | "));
    }
  }
  return actions;
}

async function handleCommand(db, env, msg, cmd, argsText) {
  const chatId = msg.chat.id;
  const senderId = Number(msg.from?.id || 0);
  const now = localNowDate();
  const nowIso = formatLocalISO(now);
  const reply = (text) =>
    tgCall(env, "sendMessage", {
      chat_id: chatId,
      message_thread_id: msg.message_thread_id,
      reply_to_message_id: msg.message_id,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      text,
    });

  if (cmd === "myid") {
    return reply(`🆔 Your Telegram User ID: <code>${senderId}</code>`);
  }
  if (cmd === "chatid") {
    return reply(`💬 Chat ID: <code>${chatId}</code>${msg.message_thread_id ? `\n🧵 Topic ID: <code>${msg.message_thread_id}</code>` : ""}`);
  }
  if (cmd === "start" || cmd === "dashboard") {
    return reply(
      `✅ <b>Dashboard-SA (100% Cloudflare Workers + D1)</b>\n` +
        `🌐 Live Dashboard: https://dashboard-sa.dashboard-sa-kh.workers.dev\n` +
        `📊 Report Daily: https://dashboard-sa.dashboard-sa-kh.workers.dev/#report-daily`
    );
  }

  if (cmd === "db_size" || cmd === "hermes_status") {
    const topTableNames = [
      "sale_photo_reports",
      "pin_history",
      "missing_sale_photo_alerts",
      "sa_list",
      "sa_users",
      "incident_memory",
      "voice_reason_history",
      "telegram_groups",
    ];
    let sizeAfterBytes = 0;
    let rowCounts = topTableNames.map((name) => ({ name, rows: 0 }));
    try {
      const tblRes = await db.batch(topTableNames.map((t) => db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`)));
      sizeAfterBytes = Number(tblRes[0]?.meta?.size_after || 0);
      rowCounts = topTableNames.map((name, idx) => ({
        name,
        rows: Number(tblRes[idx]?.results?.[0]?.c || 0),
      }));
      if (env.ASSETS_KV) {
        await env.ASSETS_KV.put("_d1_table_counts_cache", JSON.stringify({ sizeAfterBytes, rowCounts }), { expirationTtl: 86400 }).catch(() => {});
      }
    } catch {
      if (env.ASSETS_KV) {
        const cached = await env.ASSETS_KV.get("_d1_table_counts_cache", "json").catch(() => null);
        if (cached?.rowCounts) {
          sizeAfterBytes = Number(cached.sizeAfterBytes || 0);
          rowCounts = cached.rowCounts;
        }
      }
    }
    const totalRows = Math.max(1, rowCounts.reduce((s, r) => s + r.rows, 0));
    const usage = await getD1UsageStats(db, env, sizeAfterBytes, totalRows);
    const guardActions = await runHermesD1Guard(db, env, usage).catch(() => []);

    const dotFor = (pct) => (pct >= 80 ? "🔴" : pct >= 65 ? "🟡" : "🟢");
    const statusDot =
      usage.storagePct >= 80 || usage.readPct >= 80 || usage.writePct >= 80
        ? "🔴"
        : usage.readPct >= 65 || usage.writePct >= 65
        ? "🟡"
        : "🟢";
    const tableLines = rowCounts
      .sort((a, b) => b.rows - a.rows)
      .map((t) => {
        const estMb = (usage.totalMb * (t.rows / totalRows)).toFixed(3);
        return `• <code>${t.name}</code>: ${estMb} MB (${t.rows} rows)`;
      })
      .join("\n");
    const guardStatus = guardActions.length
      ? guardActions.join("; ")
      : "Normal (Auto-Protect &gt;= 80%)";
    const meteredDisp =
      usage.meteredKbMo >= 1024
        ? `${(usage.meteredKbMo / 1024).toFixed(2)} MB-mo`
        : `${usage.meteredKbMo.toFixed(2)} kB-mo`;

    return reply(
      `${statusDot} <b>ទំហំ Database &amp; Server Resources</b>\n` +
        `ទំហំប្រើប្រាស់ (DB Used): <b>${usage.totalMb.toFixed(2)} MB / 5,000 MB (${usage.storagePct.toFixed(2)}%)</b>\n` +
        `ប្រភេទ Database: <b>Cloudflare D1 (APAC)</b> · Tables: <b>16</b>\n\n` +
        `<b>Cloudflare D1 Quota &amp; Usage (Daily UTC):</b>\n` +
        `${dotFor((usage.totalDatabases / usage.maxDatabases) * 100)} Total databases: <b>${usage.totalDatabases} / ${usage.maxDatabases} (${Math.round((usage.totalDatabases / usage.maxDatabases) * 100)}%)</b>\n` +
        `${dotFor(usage.readPct)} Rows read: <b>${Math.round(usage.rowsRead).toLocaleString("en-US")} / 5,000,000 (${usage.readPct.toFixed(2)}%)</b>\n` +
        `${dotFor(usage.writePct)} Rows written: <b>${Math.round(usage.rowsWritten).toLocaleString("en-US")} / 100,000 (${usage.writePct.toFixed(2)}%)</b>\n` +
        `${dotFor(usage.storagePct)} Total storage: <b>${usage.totalMb.toFixed(2)} MB / 5 GB (${usage.storagePct.toFixed(2)}%)</b>\n` +
        `🟢 Metered storage: <b>${meteredDisp}</b>\n` +
        `🛡️ Hermes Quota Guard: <b>${guardStatus}</b>\n\n` +
        `<b>ធនធាន Server (Cloudflare Workers Edge):</b>\n` +
        `🟢 Runtime: <b>Cloudflare Workers (Serverless - 0ms Cold Start)</b>\n` +
        `🟢 Plan: <b>Free Tier (\$0/mo · 100k req/day · 5 GB D1)</b>\n` +
        `🟢 Webhook &amp; Cron: <b>Active (24/7 Edge)</b>\n` +
        `🟢 Hermes AI: <b>Active (5-min Audit · Auto-Heal · Auto-Protect &gt;= 80%)</b>\n\n` +
        `<b>តារាងធំបំផុត (Top Tables):</b>\n` +
        `${tableLines}\n\n` +
        `✅ គ្មានតារាងដែលមិនប្រើប្រាស់ទេ (0 unused tables).\n` +
        `💡 ប្រើ /db_purge ដើម្បីសម្អាត Log ចាស់ៗដោយសុវត្ថិភាព។`
    );
  }
  if (cmd === "db_purge") {
    const days = /^\d+$/.test(argsText) ? Math.max(7, Number(argsText)) : 30;
    const cutoff = `${addDaysStr(localTodayStr(now), -days)}T00:00:00`;
    const [mRes, vRes] = await db.batch([
      db.prepare(`DELETE FROM missing_sale_photo_alerts WHERE missed_at < ?`).bind(cutoff),
      db.prepare(`DELETE FROM voice_reason_history WHERE received_at < ?`).bind(cutoff),
    ]);
    return reply(
      `🧹 <b>DB Purge Completed (&gt;${days} days)</b>\n` +
        `• Cleared <code>missing_sale_photo_alerts</code>: <b>${mRes.meta?.changes || 0}</b>\n` +
        `• Cleared <code>voice_reason_history</code>: <b>${vRes.meta?.changes || 0}</b>\n` +
        `✅ Core business tables (Master SA, Pins, Reports, Groups, Holidays) untouched.`
    );
  }
  if (cmd === "purge_before") {
    if (!GLOBAL_MANAGEMENT_USER_IDS.has(senderId)) {
      return reply("⛔ This command is restricted to management.");
    }
    const targetDay = argsText.trim();
    const cutoffDate = new Date(`${targetDay}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(targetDay) ||
      Number.isNaN(cutoffDate.getTime()) ||
      cutoffDate.toISOString().slice(0, 10) !== targetDay ||
      targetDay > localTodayStr(now)
    ) {
      return reply("Usage: <code>/purge_before YYYY-MM-DD</code>. Enter a valid date up to today.");
    }
    const cutoff = `${targetDay}T00:00:00`;
    try {
      const [rRes, pRes, mRes, vRes] = await db.batch([
        db.prepare(`DELETE FROM sale_photo_reports WHERE id IN (SELECT id FROM sale_photo_reports WHERE submitted_at < ? LIMIT 1000)`).bind(cutoff),
        db.prepare(`DELETE FROM pin_history WHERE id IN (SELECT id FROM pin_history WHERE pinned_at < ? LIMIT 1000)`).bind(cutoff),
        db.prepare(`DELETE FROM missing_sale_photo_alerts WHERE id IN (SELECT id FROM missing_sale_photo_alerts WHERE missed_at < ? LIMIT 1000)`).bind(cutoff),
        db.prepare(`DELETE FROM voice_reason_history WHERE id IN (SELECT id FROM voice_reason_history WHERE received_at < ? LIMIT 1000)`).bind(cutoff),
      ]);
      return reply(
        `🧹 <b>Batched Purge Before <code>${targetDay}</code> (max 1,000/table)</b>\n` +
          `• <code>sale_photo_reports</code> deleted: <b>${rRes.meta?.changes || 0}</b>\n` +
          `• <code>pin_history</code> deleted: <b>${pRes.meta?.changes || 0}</b>\n` +
          `• <code>missing_sale_photo_alerts</code> deleted: <b>${mRes.meta?.changes || 0}</b>\n` +
          `• <code>voice_reason_history</code> deleted: <b>${vRes.meta?.changes || 0}</b>\n` +
          `💡 Run <code>/purge_before ${targetDay}</code> again if any table hit 1,000.`
      );
    } catch (e) {
      return reply(`⚠️ <b>Purge paused (D1 daily write limit reached):</b> <code>${String(e?.message || e).slice(0, 120)}</code>\nTry again after <b>07:00 ICT</b> reset.`);
    }
  }
  if (cmd === "stop_miss_alert") {
    await db.prepare(`UPDATE monitoring_preferences SET missing_report_followup_enabled = 0 WHERE id = 1`).run();
    return reply("⏸ <b>Missing Report follow-up paused for today.</b>\n24/7 check-in & photo tracking remains ON. Auto-resumes next working day.");
  }
  if (cmd === "start_miss_alert") {
    await db.prepare(`UPDATE monitoring_preferences SET missing_report_followup_enabled = 1 WHERE id = 1`).run();
    return reply("▶️ <b>Missing Report follow-up resumed ON.</b>");
  }
  if (cmd === "break_bot_1h" || cmd === "break_bot_2h") {
    const hrs = cmd === "break_bot_2h" ? 2 : 1;
    const until = formatLocalISO(localNowDate(Date.now() + hrs * 3600 * 1000));
    await db.prepare(`UPDATE monitoring_preferences SET bot_paused_until = ?, bot_pause_reason = ? WHERE id = 1`).bind(until, `Break ${hrs}h`).run();
    return reply(`⏸ <b>Bot alerts paused for ${hrs}h</b> (until <code>${until.replace("T", " ")}</code>). Check-ins still saved 24/7.`);
  }
  if (cmd === "resume_bot") {
    await db.prepare(`UPDATE monitoring_preferences SET bot_paused_until = NULL, bot_pause_reason = NULL WHERE id = 1`).run();
    return reply("▶️ <b>Bot alerts resumed.</b>");
  }
  if (cmd === "set_error_topic" && GLOBAL_MANAGEMENT_USER_IDS.has(senderId)) {
    const tid = msg.message_thread_id || null;
    await db.prepare(`UPDATE monitoring_preferences SET controller_alert_group_id = ?, hermes_error_topic_id = ? WHERE id = 1`).bind(chatId, tid).run();
    return reply(`✅ Hermes error topic set to chat <code>${chatId}</code> · topic <code>${tid || "main"}</code>.`);
  }
  if (cmd === "al") {
    const today = localTodayStr(now);
    const rawArg = String(argsText || "").trim();
    const tokens = rawArg ? rawArg.split(/\s+/) : [];
    let isOff = false;
    let period = "day";
    let targetDate = today;
    const nameParts = [];
    for (const tok of tokens) {
      const low = tok.toLowerCase();
      if (low === "off" || low === "cancel") {
        isOff = true;
      } else if (low === "morning" || low === "am") {
        period = "morning";
      } else if (low === "afternoon" || low === "pm") {
        period = "afternoon";
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(tok)) {
        targetDate = tok;
      } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(tok)) {
        const [dd, mm, yyyy] = tok.split("/");
        targetDate = `${yyyy}-${mm}-${dd}`;
      } else {
        nameParts.push(tok);
      }
    }
    const targetQuery = nameParts.join(" ").trim();
    let targetSa = null;
    let targetTid = 0;

    if (msg.reply_to_message?.from?.id && !msg.reply_to_message.from.is_bot && !targetQuery) {
      targetTid = Number(msg.reply_to_message.from.id);
      targetSa = await db.prepare(`SELECT * FROM sa_list WHERE is_deleted = 0 AND telegram_user_id = ? LIMIT 1`).bind(targetTid).first();
    } else if (targetQuery) {
      const cleanUname = targetQuery.replace(/^@/, "").trim().toLowerCase();
      if (/^\d{5,}$/.test(targetQuery)) {
        targetSa = await db
          .prepare(`SELECT * FROM sa_list WHERE is_deleted = 0 AND (telegram_user_id = ? OR employee_id = ?) LIMIT 1`)
          .bind(Number(targetQuery), targetQuery)
          .first();
        targetTid = Number(targetSa?.telegram_user_id || targetQuery);
      } else if (targetQuery.startsWith("@")) {
        targetSa = await db
          .prepare(`SELECT * FROM sa_list WHERE is_deleted = 0 AND LOWER(REPLACE(COALESCE(username,''), '@', '')) = ? LIMIT 1`)
          .bind(cleanUname)
          .first();
        if (!targetSa) {
          const su = await db
            .prepare(`SELECT telegram_user_id, "Name" AS name FROM sa_users WHERE LOWER(REPLACE(COALESCE("Username",''), '@', '')) = ? LIMIT 1`)
            .bind(cleanUname)
            .first();
          if (su) targetTid = Number(su.telegram_user_id);
        } else {
          targetTid = Number(targetSa.telegram_user_id || 0);
        }
      } else {
        const gTitle = String(msg.chat?.title || "").trim().toLowerCase();
        const matches = await db
          .prepare(`SELECT * FROM sa_list WHERE is_deleted = 0 AND is_active = 1 AND LOWER(name) LIKE ? LIMIT 10`)
          .bind(`%${targetQuery.toLowerCase()}%`)
          .all();
        const list = matches?.results || [];
        targetSa =
          list.find((r) => String(r.name || "").trim().toLowerCase() === targetQuery.toLowerCase()) ||
          (gTitle ? list.find((r) => String(r.group_name || "").trim().toLowerCase() === gTitle) : null) ||
          list[0] ||
          null;
        if (!targetSa) {
          const su = await db
            .prepare(`SELECT telegram_user_id, "Name" AS name FROM sa_users WHERE group_id = ? AND LOWER("Name") LIKE ? LIMIT 1`)
            .bind(chatId, `%${targetQuery.toLowerCase()}%`)
            .first();
          if (su) {
            targetTid = Number(su.telegram_user_id);
            targetSa = { name: su.name, telegram_user_id: targetTid };
          }
        } else {
          targetTid = Number(targetSa.telegram_user_id || 0);
        }
      }
      if (!targetTid) {
        return reply(`⚠️ រកមិនឃើញ SA <b>${targetQuery.replace(/[<>&]/g, " ")}</b> ក្នុង Master SA ទេ (SA not found).`);
      }
    } else {
      targetTid = senderId;
      targetSa = await db.prepare(`SELECT * FROM sa_list WHERE is_deleted = 0 AND telegram_user_id = ? LIMIT 1`).bind(targetTid).first();
    }

    const displayName = String(targetSa?.name || targetTid).replace(/[<>&]/g, " ");
    if (isOff) {
      await db.prepare(`UPDATE sa_users SET alert_pause_start = NULL, alert_paused_until = NULL, alert_pause_reason = NULL, updated_at = ? WHERE telegram_user_id = ?`).bind(nowIso, targetTid).run();
      if (env?.ASSETS_KV) {
        await env.ASSETS_KV.delete("_api:https://dashboard-sa.dashboard-sa-kh.workers.dev/api/workspace").catch(() => {});
      }
      return reply(`✅ Annual Leave cancelled for <b>${displayName}</b> (<code>${targetTid}</code>).`);
    }
    const sIso = period === "afternoon" ? `${targetDate}T13:00:00` : `${targetDate}T00:00:00`;
    const eIso = period === "morning" ? `${targetDate}T12:00:00` : `${targetDate}T23:59:59`;
    const reason = period === "morning" ? "AL_MORNING" : period === "afternoon" ? "AL_AFTERNOON" : "AL_DAY";
    const upd = await db
      .prepare(`UPDATE sa_users SET alert_pause_start = ?, alert_paused_until = ?, alert_pause_reason = ?, updated_at = ? WHERE telegram_user_id = ?`)
      .bind(sIso, eIso, reason, nowIso, targetTid)
      .run();
    if (!upd?.meta?.changes) {
      await db
        .prepare(
          `INSERT INTO sa_users (telegram_user_id, group_id, group_name, "Name", "Username", official_name, region, dealer, position, working_time, is_from_list, source_type, alert_pause_start, alert_paused_until, alert_pause_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'excel', ?, ?, ?, ?, ?)`
        )
        .bind(
          targetTid,
          chatId < 0 ? chatId : 0,
          targetSa?.group_name || String(msg.chat?.title || ""),
          targetSa?.name || `SA ${targetTid}`,
          targetSa?.username || null,
          targetSa?.name || null,
          targetSa?.region || null,
          targetSa?.dealer || null,
          targetSa?.position || "SA",
          targetSa?.working_time || "7:00am-5:00pm",
          sIso,
          eIso,
          reason,
          nowIso,
          nowIso
        )
        .run();
    }
    if (env?.ASSETS_KV) {
      await env.ASSETS_KV.delete("_api:https://dashboard-sa.dashboard-sa-kh.workers.dev/api/workspace").catch(() => {});
    }
    return reply(`✅ Annual Leave (<b>${reason}</b>) set for <b>${displayName}</b> (<code>${targetTid}</code>) on <b>${targetDate}</b>.`);
  }
  if (cmd === "set_approve_topic") {
    if (!env?.ASSETS_KV) return reply("⚠️ KV not configured.");
    const tidTopic = msg.message_thread_id || null;
    await env.ASSETS_KV.put(
      "_approve_view_topic",
      JSON.stringify({ chat_id: chatId, topic_id: tidTopic }),
      { expirationTtl: 86400 * 365 }
    ).catch(() => {});
    return reply(`✅ Approve_View_Page bound to chat <code>${chatId}</code>${tidTopic ? ` · topic <code>${tidTopic}</code>` : ""}.`);
  }
  if (cmd === "set_wrong_plan_topic") {
    if (!env?.ASSETS_KV) return reply("⚠️ KV not configured.");
    const tidTopic = msg.message_thread_id || null;
    await env.ASSETS_KV.put(
      "_wrong_plan_topic",
      JSON.stringify({ chat_id: chatId, topic_id: tidTopic }),
      { expirationTtl: 86400 * 365 }
    ).catch(() => {});
    return reply(`✅ Wrong Plan alerts bound to chat <code>${chatId}</code>${tidTopic ? ` · topic <code>${tidTopic}</code>` : ""}.`);
  }
  if (cmd === "status") {
    const today = localTodayStr(now);
    const pins = await db
      .prepare(`SELECT COUNT(*) AS c, COUNT(DISTINCT telegram_user_id) AS u FROM pin_history WHERE group_id = ? AND COALESCE(event_at, pinned_at) >= ?`)
      .bind(chatId, `${today}T00:00:00`)
      .first();
    return reply(`📊 <b>Today (${today}) Group Status</b>\n• Active SA: <b>${pins?.u || 0}</b>\n• Total Check-ins: <b>${pins?.c || 0}</b>`);
  }
  return null;
}

async function sendHermesAlert(db, env, component, errMsg) {
  try {
    const nowIso = formatLocalISO();
    const msg = String(errMsg || "").slice(0, 500);
    const isQuotaErr = /exceeded D1's free tier/i.test(msg);
    const sig = isQuotaErr ? `cf:d1_quota:${msg.slice(0, 45)}` : `cf:${component}:${msg.slice(0, 60)}`;
    if (env?.ASSETS_KV) {
      const dedupeKey = `_hermes:err_dedupe:${sig.replace(/[^a-zA-Z0-9:_-]/g, "_").slice(0, 80)}`;
      const seen = await env.ASSETS_KV.get(dedupeKey).catch(() => null);
      if (seen) return;
      await env.ASSETS_KV.put(dedupeKey, "1", { expirationTtl: isQuotaErr ? 21600 : 300 }).catch(() => {});
    }
    if (!isQuotaErr) {
      await db
        .prepare(
          `INSERT INTO incident_memory (error_signature, component, severity, symptoms, root_cause, playbook_name, resolution_steps, status, occurrence_count, auto_healed, recovery_seconds, verified_checks, detected_at)
           VALUES (?, ?, 'error', ?, 'Cloudflare Worker runtime exception', 'escalate_unknown', 'Logged to D1 incident_memory & alerted SA_Controll', 'escalated', 1, 0, 0, 0, ?)`
        )
        .bind(sig, component, msg, nowIso)
        .run()
        .catch(() => {});
    }

    const prefs = await db
      .prepare(`SELECT hermes_enabled, controller_alert_group_id, hermes_error_topic_id FROM monitoring_preferences WHERE id = 1`)
      .first();
    if (prefs && prefs.hermes_enabled === 0) return;
    const chatId = prefs?.controller_alert_group_id || -1004464440125;
    const topicId = prefs?.hermes_error_topic_id || 2300;
    await tgCall(env, "sendMessage", {
      chat_id: chatId,
      message_thread_id: topicId,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      text:
        `🔴 <b>ប្រព័ន្ធរកឃើញបញ្ហា · Hermes AI (Cloudflare)</b>\n` +
        `ផ្នែក (Component): <code>${component}</code>\n` +
        `ម៉ោង (Time): <code>${nowIso.replace("T", " ")}</code>\n` +
        `រោគសញ្ញា (Error): <code>${msg.replace(/[<>&]/g, " ")}</code>`,
    });
  } catch {
    // Never throw inside error reporter
  }
}

export { sendHermesAlert };

async function resolveVoiceReason(env, msg, text) {
  const voiceInfo = extractTelegramVoice(msg);
  if (!voiceInfo) return { reason: text, voiceText: "" };
  if (text) return { reason: text, voiceText: text };
  try {
    const stt = await transcribeTelegramVoice(env, voiceInfo);
    if (stt?.text) {
      return { reason: `🎙 ${stt.text}`, voiceText: stt.text };
    }
  } catch (err) {
    console.warn("SA voice transcription failed:", err?.message || err);
  }
  return { reason: "🎙 [Voice Reason]", voiceText: "" };
}

async function saveMissingReason(db, env, msg, text) {
  const alert = msg.reply_to_message;
  const botId = Number(String(env.TELEGRAM_BOT_TOKEN || "").split(":")[0]);
  const hasVoice = Boolean(msg.voice || msg.audio);
  if (!botId || !alert?.from?.is_bot || Number(alert.from.id) !== botId || (!text && !hasVoice) || msg.location || (text && looksLikeSaleForm(text))) {
    return false;
  }

  const alertText = String(alert.text || "");
  const window = alertText.match(/^⏰ Missing Sale Photo \/ GPS \(\d{2}:\d{2} - (\d{2}):([0-5]\d)\)(?:\r?\n|$)/)
    || (alertText.startsWith("➡️🔴 បងៗមិនទាន់បានទម្លាក់រូបភាពលក់")
      ? alertText.match(/^Time Submitted: \d{1,2}:\d{2} (?:AM|PM) - (\d{1,2}):([0-5]\d) (AM|PM)\r?$/m)
      : null);
  if (!window) return false;

  const resolved = await resolveVoiceReason(env, msg, text);
  const rawReason = resolved.reason || "";
  const reason = rawReason.replace(/(?<![\p{L}\p{N}_])@[A-Za-z0-9_]{5,32}\b/gu, " ").replace(/\s+/g, " ").replace(/^[ |,-]+|[ |,-]+$/g, "");
  if (!reason || !msg.message_id || !alert.message_id) return true;

  // Older Worker alerts have no message ID on the row. Match their exact local window.
  const alertHour = Number(window[1]);
  const hour = window[3] ? alertHour % 12 + (window[3] === "PM" ? 12 : 0) : alertHour;
  const windowEnd = alert.date && hour < 24
    ? `${localTodayStr(localNowDate(Number(alert.date) * 1000))}T${pad2(hour)}:${window[2]}:00`
    : null;
  const submittedAt = formatLocalISO(localNowDate(Number(msg.edit_date || msg.date) * 1000 || Date.now()));
  const groupId = Number(msg.chat.id);
  const senderId = Number(msg.from.id);
  await db.prepare(
    `UPDATE missing_sale_photo_alerts
     SET reason_text = ?, voice_to_text = COALESCE(NULLIF(?, ''), voice_to_text), reason_submitted_at = ?, reason_message_id = ?,
         alert_message_id = COALESCE(alert_message_id, ?)
     WHERE group_id = ? AND telegram_user_id = ?
       AND (alert_message_id = ? OR (alert_message_id IS NULL AND window_end = ?))
       AND (reason_message_id IS NULL OR reason_message_id <= ?)
       AND (reason_submitted_at IS NULL OR reason_submitted_at <= ?)
       AND (reason_message_id IS NOT ? OR reason_text IS NOT ?)
       AND EXISTS (SELECT 1 FROM sa_users WHERE group_id = ? AND telegram_user_id = ? AND is_from_list = 1)`
  ).bind(reason.slice(0, 500), resolved.voiceText.slice(0, 500), submittedAt, msg.message_id, alert.message_id, groupId, senderId, alert.message_id, windowEnd,
    msg.message_id, submittedAt, msg.message_id, reason.slice(0, 500), groupId, senderId).run();
  return true;
}

export async function handleTelegramWebhook(request, db, env) {
  if (env.TELEGRAM_WEBHOOK_SECRET &&
      request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }
  const backup = request.clone();
  try {
    return await ingestTelegramWebhook(request, db, env);
  } catch {
    try {
      const update = await backup.json();
      if (!Number.isSafeInteger(update?.update_id)) throw new Error("Invalid Telegram update ID");
      const msg = update.message || update.edited_message;
      const text = String(msg?.text || "").trim();
      if (!msg || msg.from?.is_bot || text.startsWith("/")) {
        throw new Error("Interactive operations require redelivery");
      }
      const recoverReason = Boolean(text && !text.startsWith("/") && !msg?.location &&
        !msg?.photo && !looksLikeSaleForm(text));
      await enqueueKvFallback(env, "update", { update, recoverReason });
      return new Response("queued", { status: 200 });
    } catch {
      console.error(JSON.stringify({ component: "telegram_recovery", status: "not_persisted", retry: true }));
      return new Response("Temporary storage failure. Retry delivery.", { status: 503 });
    }
  }
}

async function ingestTelegramWebhook(request, db, env) {
  if (env.TELEGRAM_WEBHOOK_SECRET) {
    const hdr = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    if (hdr !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("Forbidden", { status: 403 });
    }
  }
  const update = await request.json().catch(() => null);
  if (update?.callback_query) {
    await handleApproveCallback(update.callback_query, db, env);
    return new Response("ok");
  }
  const msg = update?.message || update?.edited_message;
  if (!msg || !msg.from || msg.from.is_bot) {
    return new Response("ok");
  }

  const text = String(msg.text || msg.caption || "").trim();
  const cmdMatch = text.match(/^\/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (cmdMatch) {
    await handleCommand(db, env, msg, cmdMatch[1].toLowerCase(), (cmdMatch[2] || "").trim());
    return new Response("ok");
  }

  // Group tracking (24/7 — Mon to Sun, including weekends & holidays)
  if (Number(msg.chat?.id || 0) >= 0) {
    return new Response("ok");
  }

  if (await saveMissingReason(db, env, msg, text)) {
    return new Response("ok");
  }

  const replied = msg.reply_to_message;
  const tid = Number(msg.from.id);
  const gid = Number(msg.chat.id);
  const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
  const isSaleReport = hasPhoto || Boolean(text && !text.startsWith("/") && looksLikeSaleForm(text));
  const isLocationPin = Boolean(msg.location && msg.location.latitude != null && msg.location.longitude != null);
  const hasVoice = Boolean(msg.voice || msg.audio);
  const isReplyToBot = Boolean(replied?.from?.is_bot);
  const cleanReason = hasVoice
    ? text || "[Voice Reason]"
    : !hasPhoto && !msg.location && text && !text.startsWith("/") && !looksLikeSaleForm(text)
    ? text.trim()
    : "";
  const eventMs = msg.date ? Number(msg.date) * 1000 : Date.now();
  const localDt = localNowDate(eventMs);
  const todayKeyStr = localTodayStr(localDt);
  const missedMemKey = `${todayKeyStr}:${gid}:${tid}`;
  const isMissingReason = Boolean(
    gid < 0 && cleanReason && cleanReason.length >= 2 &&
    (hasVoice || isReplyToBot || MEM_MISSED_TODAY.has(missedMemKey) || env.RECOVERY_REASON)
  );

  // Skip casual group chatter/stickers/reactions with 0 D1 reads
  if (!isSaleReport && !isLocationPin && !isMissingReason) {
    return new Response("ok");
  }

  const nowIso = formatLocalISO(localDt);
  const [winStart, winEnd] = getWindowBounds(localDt);
  const gname = String(msg.chat.title || gid);
  const fullName = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ").trim() || msg.from.username || String(tid);
  const uname = msg.from.username || null;

  let saUserId = null;
  let region = regionFromGroup(gname) || "";
  let dealer = normalizeDealerCode("", gname) || "";
  try {
    const gu = await ensureGroupAndUser(db, env, msg.chat, msg.from, nowIso);
    saUserId = gu.saUserId;
    region = gu.region || region;
    dealer = gu.dealer || dealer;
  } catch {
    // D1 quota/transient error — continue so KV Auto-Queue still captures pins & reports!
  }
  const sameReply = Boolean(replied && Number(replied.from?.id) === tid);

  // 1. Photo or text sale form
  if (isSaleReport) {
    const rLoc = sameReply ? replied?.location : null;
    const rLat = rLoc ? Number(rLoc.latitude) : null;
    const rLon = rLoc ? Number(rLoc.longitude) : null;
    const msgIdNum = Number(msg.message_id);
    const msgMemKey = `${gid}:${tid}:${msgIdNum}`;
    const albumKey = msg.media_group_id ? `${gid}:${tid}:${msg.media_group_id}` : null;
    const isEdit = Boolean(update.edited_message);
    let existing = null;
    if (isEdit || env.RECOVERY_REPLAY) {
      const todayStart = `${localTodayStr(localDt)}T00:00:00`;
      existing = await db
        .prepare(`SELECT id FROM sale_photo_reports WHERE submitted_at >= ? AND group_id = ? AND telegram_user_id = ? AND telegram_message_id = ? LIMIT 1`)
        .bind(todayStart, gid, tid, msgIdNum)
        .first();
    } else if (MEM_TG_MSG.has(msgMemKey)) {
      existing = { id: MEM_TG_MSG.get(msgMemKey) };
    } else if (albumKey && MEM_TG_ALBUM.has(albumKey) && !text) {
      // Smart album filter: skip extra captionless photos in the same Telegram media_group_id
      existing = { id: true };
    }
    if (existing) {
      if (text && typeof existing.id === "number") {
        await db.prepare(`UPDATE sale_photo_reports SET caption = ? WHERE id = ?`).bind(text, existing.id).run();
      }
    } else {
      let insRep = null;
      try {
        insRep = await db
          .prepare(
            `INSERT INTO sale_photo_reports
             (sa_user_id, telegram_user_id, group_id, group_name, name, username, caption, media_group_id, reply_lat, reply_lon, reply_map_link, telegram_message_id, replied_message_id, submitted_at, window_start, window_end)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            saUserId,
            tid,
            gid,
            gname,
            fullName,
            uname,
            text || null,
            msg.media_group_id || null,
            rLat,
            rLon,
            rLat !== null && rLon !== null ? `https://maps.google.com/?q=${rLat},${rLon}` : null,
            msgIdNum,
            rLoc && replied ? Number(replied.message_id) : null,
            nowIso,
            winStart,
            winEnd
          )
          .run();
      } catch {
        await enqueueKvFallback(env, "rep", {
          tid, gid, gname, fullName, uname, caption: text || null, mgid: msg.media_group_id || null,
          rLat, rLon, map_link: rLat !== null && rLon !== null ? `https://maps.google.com/?q=${rLat},${rLon}` : null,
          msgIdNum, replyId: rLoc && replied ? Number(replied.message_id) : null, nowIso, winStart, winEnd,
        });
      }
      capMap(MEM_TG_MSG, 3000);
      MEM_TG_MSG.set(msgMemKey, insRep?.meta?.last_row_id || true);
      if (albumKey) {
        if (MEM_TG_ALBUM.size > 3000) MEM_TG_ALBUM.clear();
        MEM_TG_ALBUM.add(albumKey);
      }
    }
  }

  // 2. GPS location pin
  if (isLocationPin) {
    const lat = Number(msg.location.latitude);
    const lon = Number(msg.location.longitude);
    const updateId = update.update_id ? Number(update.update_id) : null;
    let dup = !env.RECOVERY_REPLAY && updateId ? MEM_TG_UPD.has(updateId) : false;
    if (env.RECOVERY_REPLAY && updateId) {
      dup = Boolean(await db.prepare(
        `SELECT id FROM pin_history WHERE pinned_at >= ? AND group_id = ? AND telegram_user_id = ? AND telegram_update_id = ? LIMIT 1`
      ).bind(`${todayKeyStr}T00:00:00`, gid, tid, updateId).first());
    }
    if (!dup) {
      const [prov, dist, comm] = await resolveGeoFromD1(db, env, lat, lon).catch(() => ["", "", ""]);
      const linkedCaption = sameReply ? String(replied?.caption || replied?.text || "") : "";
      const details = looksLikeSaleForm(linkedCaption) ? reportDetails(linkedCaption) : {};
      const todayKey = localTodayStr(localDt);
      const todayStart = `${todayKey}T00:00:00`;
      const prevMemKey = `${gid}:${tid}:${todayKey}`;
      let prevPin = MEM_PREV_PIN.get(prevMemKey) || null;
      if (!prevPin) {
        prevPin = await db
          .prepare(`SELECT lat, lon FROM pin_history WHERE pinned_at >= ? AND telegram_user_id = ? AND group_id = ? ORDER BY pinned_at DESC LIMIT 1`)
          .bind(todayStart, tid, gid)
          .first()
          .catch(() => null);
      }
      capMap(MEM_PREV_PIN, 2000);
      MEM_PREV_PIN.set(prevMemKey, { lat, lon });
      let legKm = 0.01;
      if (prevPin) {
        legKm = Math.max(0.01, Math.round(haversineKm(Number(prevPin.lat), Number(prevPin.lon), lat, lon) * 100) / 100);
      }
      try {
        await db
          .prepare(
            `INSERT INTO pin_history
             (sa_user_id, telegram_user_id, group_id, group_name, name, username, lat, lon, map_link, pinned_at, event_at, outlet_name, reported_employee_id, telegram_update_id, region, dealer, province, district, commune, geo_checked, leg_km, window_start, window_end)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
          )
          .bind(
            saUserId,
            tid,
            gid,
            gname,
            fullName,
            uname,
            lat,
            lon,
            `https://maps.google.com/?q=${lat},${lon}`,
            nowIso,
            nowIso,
            details["outlet name"] || null,
            details.id || null,
            updateId,
            region || null,
            dealer || null,
            prov || null,
            dist || null,
            comm || null,
            legKm,
            winStart,
            winEnd
          )
          .run();
      } catch {
        await enqueueKvFallback(env, "pin", {
          tid, gid, gname, fullName, uname, lat, lon,
          map_link: `https://maps.google.com/?q=${lat},${lon}`,
          nowIso, outlet_name: details["outlet name"] || null, reported_emp: details.id || null,
          updateId, region: region || null, dealer: dealer || null,
          prov: prov || null, dist: dist || null, comm: comm || null, legKm, winStart, winEnd,
        });
      }
      if (updateId) {
        if (MEM_TG_UPD.size > 5000) MEM_TG_UPD.clear();
        MEM_TG_UPD.add(updateId);
      }
      const lastPinUpd = MEM_SA_PIN_UPD.get(`${gid}:${tid}`) || 0;
      if (Date.now() - lastPinUpd >= 300000) {
        await db
          .prepare(`UPDATE sa_users SET lat = ?, lon = ?, "Map_Link" = ?, last_pin_at = ?, updated_at = ? WHERE telegram_user_id = ? AND group_id = ?`)
          .bind(lat, lon, `https://maps.google.com/?q=${lat},${lon}`, nowIso, nowIso, tid, gid)
          .run()
          .catch(() => {});
        capMap(MEM_SA_PIN_UPD, 2000);
        MEM_SA_PIN_UPD.set(`${gid}:${tid}`, Date.now());
      }

      // 2b. Wrong Plan Check-in detection against monthly SA Route Plan (0 D1 reads)
      try {
        const plan = await getTgRoutePlan(env, todayKey.slice(0, 7));
        if (plan?.plans && comm) {
          let empId = String(details.id || "").replace(/\D+/g, "");
          if (!empId) {
            const saRow = await db.prepare(`SELECT employee_id FROM sa_list WHERE telegram_user_id = ? AND is_deleted = 0 LIMIT 1`).bind(tid).first().catch(() => null);
            empId = String(saRow?.employee_id || "").replace(/\D+/g, "");
          }
          const empPlan = empId ? plan.plans[empId] : null;
          const dayNum = String(Number(todayKey.slice(8, 10)));
          const dayPlan = empPlan?.days?.[dayNum];
          const plannedComs = Array.isArray(dayPlan?.c) ? dayPlan.c : [];
          const normComBase = (s) =>
            String(s || "")
              .trim()
              .toLowerCase()
              .replace(/\b(ti\s*(muoy|pir|bei|buon|pram|prammuoy)|[1-9])\b/g, "")
              .replace(/[^a-z0-9]+/g, "");
          const [vGrid, p516] = await Promise.all([loadVillageGrid(env), loadPriority516(env)]);
          const vInfo = findNearestVillage(vGrid, lat, lon);
          const saRoleObj = empId ? p516?.sa_roles?.[empId] : null;
          const isCritSa = Boolean(saRoleObj?.crit);
          const hit516 = isCritSa ? matchCommune516(p516, comm || vInfo?.commune_en, dist) : null;
          const wrong516 = Boolean(isCritSa && (comm || vInfo?.commune_en) && !hit516);
          const rawPlanNorm = String(dayPlan?.raw || "").replace(/[\s\u200b]+/g, "");
          const vilKmNorm = String(vInfo?.village_km || "").replace(/[\s\u200b]+/g, "");
          const matchedByVil = Boolean(vilKmNorm && vilKmNorm.length >= 2 && rawPlanNorm.includes(vilKmNorm));
          const actBase = normComBase(comm || vInfo?.commune_en);
          const isMatchedCom = plannedComs.some((c) => {
            const pc = normComBase(c);
            return pc === actBase || (pc.length >= 4 && actBase.length >= 4 && (pc.includes(actBase) || actBase.includes(pc)));
          });
          if (wrong516 || (dayPlan && !dayPlan.off && !matchedByVil && plannedComs.length > 0 && actBase && !isMatchedCom)) {
            const wpKey = `${todayKey}:${tid}:${(comm || "").toLowerCase()}:${wrong516 ? "516" : "plan"}`;
            if (!MEM_WRONG_PLAN_SENT.has(wpKey)) {
              if (MEM_WRONG_PLAN_SENT.size > 3000) MEM_WRONG_PLAN_SENT.clear();
              MEM_WRONG_PLAN_SENT.add(wpKey);
              const wpTarget = (await env?.ASSETS_KV?.get("_wrong_plan_topic", "json").catch(() => null)) || { chat_id: -1004464440125, topic_id: null };
              const payload = {
                chat_id: wpTarget.chat_id,
                parse_mode: "HTML",
                disable_web_page_preview: true,
                text:
                  `🚨 <b>${wrong516 ? "Outside 516 Priority Communes (SA Critical Location)" : "Wrong Plan Check In"}</b>\n` +
                  `• SA: <b>${fullName.replace(/[<>&]/g, " ")}</b> (<code>${empId}</code> · ${saRoleObj?.role || "SA"})\n` +
                  `• Group: <code>${gname.replace(/[<>&]/g, " ")}</code>\n` +
                  `• Time: <code>${nowIso.replace("T", " ")}</code>\n` +
                  (dayPlan?.raw ? `• Planned: ${String(dayPlan.raw).slice(0, 120).replace(/[<>&]/g, " ")}\n` : "") +
                  (vInfo?.village ? `• Actual Village: <b>${vInfo.village.replace(/[<>&]/g, " ")}</b>\n` : "") +
                  `• Actual GPS: <b>${[prov, dist, comm].filter(Boolean).join(" / ")}</b>\n` +
                  `• Map: https://maps.google.com/?q=${lat},${lon}`,
              };
              if (wpTarget.topic_id) payload.message_thread_id = wpTarget.topic_id;
              await tgCall(env, "sendMessage", payload).catch(() => {});
            }
          }
        }
      } catch {
        // Never break check-in recording
      }
    }
  }

  // 3. Track Missing-Report Reason (only when replying to bot, voice message, or user missed today)
  if (isMissingReason) {
    const todayStart = `${todayKeyStr}T00:00:00`;
    const openAlert = await db
      .prepare(
        `SELECT id FROM missing_sale_photo_alerts
         WHERE missed_at >= ? AND group_id = ? AND telegram_user_id = ?
           AND (reason_text IS NULL OR reason_text = '')
         ORDER BY missed_at DESC, id DESC LIMIT 1`
      )
      .bind(todayStart, gid, tid)
      .first();
    if (openAlert?.id) {
      let finalReason = cleanReason;
      let finalVoiceText = "";
      if (hasVoice && !text) {
        const resolved = await resolveVoiceReason(env, msg, "");
        finalReason = resolved.reason;
        finalVoiceText = resolved.voiceText;
      }
      await db
        .prepare(
          `UPDATE missing_sale_photo_alerts
           SET reason_text = ?, voice_to_text = COALESCE(NULLIF(?, ''), voice_to_text), reason_submitted_at = ?
           WHERE id = ?`
        )
        .bind(finalReason.slice(0, 500), finalVoiceText.slice(0, 500), nowIso, openAlert.id)
        .run();
      MEM_MISSED_TODAY.delete(missedMemKey);
    }
  }

  return new Response("ok");
}

/**
 * Cloudflare Cron Trigger (every 5 minutes):
 * - At 00:00-00:04 ICT: Daily reset + auto-resume missing-report follow-up on working days
 * - During Mon-Fri working hours (08:20..11:40, 13:20..16:20 at :00/:20/:40): send missing-report alerts
 */
async function ensureD1Indexes(db, env) {
  if (!env?.ASSETS_KV) return;
  const done = await env.ASSETS_KV.get("_d1_indexes_v4_done").catch(() => null);
  if (done) return;
  try {
    await db.batch([
      db.prepare(`DROP INDEX IF EXISTS idx_pin_pinned_at`),
      db.prepare(`DROP INDEX IF EXISTS idx_pin_history_group`),
      db.prepare(`DROP INDEX IF EXISTS idx_pin_event_at`),
      db.prepare(`DROP INDEX IF EXISTS idx_reports_submitted_at`),
      db.prepare(`DROP INDEX IF EXISTS idx_sale_reports_group`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_pin_history_pinned ON pin_history(pinned_at)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_pin_grp_uid_at ON pin_history(group_id, telegram_user_id, pinned_at DESC)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_sale_reports_sub ON sale_photo_reports(submitted_at)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_miss_missed_at ON missing_sale_photo_alerts(missed_at)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_miss_grp_uid_at ON missing_sale_photo_alerts(group_id, telegram_user_id, missed_at DESC)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_sa_users_tid_gid ON sa_users(telegram_user_id, group_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_incident_detected_at ON incident_memory(detected_at DESC, id DESC)`),
      db.prepare(`DELETE FROM incident_memory WHERE id NOT IN (SELECT id FROM incident_memory ORDER BY detected_at DESC, id DESC LIMIT 200)`),
    ]);
    await env.ASSETS_KV.put("_d1_indexes_v4_done", "1", { expirationTtl: 86400 * 30 }).catch(() => {});
  } catch {
    // Will retry automatically on next cron tick (e.g. after UTC midnight quota reset)
  }
}

export async function handleCronScheduled(db, env) {
  await replayKvQueueToD1(db, env);
  await ensureD1Indexes(db, env);
  const now = localNowDate();
  const today = localTodayStr(now);
  const hour = now.getUTCHours();
  const minute = now.getUTCMinutes();
  const dow = now.getUTCDay(); // 0=Sun, 6=Sat
  const isWeekday = dow >= 1 && dow <= 5;

  // 1. Daily reset at 00:00–00:04 ICT
  if (hour === 0 && minute < 5) {
    await db.prepare(`UPDATE sa_users SET lat = NULL, lon = NULL, "Map_Link" = NULL, last_pin_at = NULL`).run();
    if (isWeekday) {
      const hol = await db.prepare(`SELECT id FROM public_holidays WHERE holiday_date = ? LIMIT 1`).bind(today).first();
      if (!hol) {
        await db.prepare(`UPDATE monitoring_preferences SET missing_report_followup_enabled = 1 WHERE id = 1`).run();
      }
    }
    return;
  }

  // 1b. Hermes D1 Quota Monitor every 30 minutes (auto-protects at >= 80%)
  if (minute % 30 === 0) {
    const sample = await db.prepare(`SELECT id FROM sale_photo_reports LIMIT 1`).first().catch(() => null);
    const usage = await getD1UsageStats(db, env, Number(sample?.meta?.size_after || 0), 43000);
    await runHermesD1Guard(db, env, usage);
  }

  // 2. Exact per-user working_time shift schedule from app/services/shift_config.py (Mon-Fri non-holidays)
  if (!isWeekday) return;
  const totalMins = hour * 60 + minute;
  const FIRST_TITLE = "➡️🔴បងៗម៉េចបានអត់ទាន់ឃើញទម្លាក់រូបភាពលក់ដំបូងចឹងបងៗ🙏";
  const REG_TITLE = "➡️🔴 បងៗមិនទាន់បានទម្លាក់រូបភាពលក់";
  const LAST_TITLE = "➡️🔴 បងៗមិនទាន់បានទម្លាក់រូបភាពលក់ចុងក្រោយ";

  const windowForFlowAt = (flow, mins) => {
    const m = mins % 60;
    if (flow === "sa_630") {
      if (mins === 7 * 60 + 20) return { startMins: 6 * 60 + 30, endMins: mins, title: FIRST_TITLE };
      if (mins >= 7 * 60 + 40 && mins <= 11 * 60 + 40 && m % 20 === 0) return { startMins: mins - 20, endMins: mins, title: REG_TITLE };
      if (mins >= 13 * 60 + 20 && mins <= 16 * 60 && m % 20 === 0) {
        return { startMins: mins - 20, endMins: mins, title: mins === 16 * 60 ? LAST_TITLE : REG_TITLE };
      }
      return null;
    }
    if (flow === "sa") {
      if (mins === 8 * 60 + 10) return { startMins: 7 * 60 + 30, endMins: mins, title: FIRST_TITLE };
      if (mins >= 8 * 60 + 30 && mins <= 11 * 60 + 50 && (mins - (7 * 60 + 50)) % 20 === 0) return { startMins: mins - 20, endMins: mins, title: REG_TITLE };
      if (mins >= 13 * 60 + 20 && mins <= 16 * 60 + 40 && m % 20 === 0) {
        return { startMins: mins - 20, endMins: mins, title: mins === 16 * 60 + 40 ? LAST_TITLE : REG_TITLE };
      }
      return null;
    }
    if (flow === "commando") {
      if (mins === 9 * 60 + 50) return { startMins: 9 * 60, endMins: mins, title: FIRST_TITLE };
      if (mins >= 10 * 60 + 10 && mins <= 11 * 60 + 50 && (mins - (9 * 60 + 50)) % 20 === 0) return { startMins: mins - 20, endMins: mins, title: REG_TITLE };
      if (mins >= 13 * 60 + 20 && mins <= 17 * 60 + 20 && m % 20 === 0) return { startMins: mins - 20, endMins: mins, title: REG_TITLE };
      if (mins >= 18 * 60 + 10 && mins <= 19 * 60 + 30 && (mins - (17 * 60 + 50)) % 20 === 0) {
        return { startMins: mins - 20, endMins: mins, title: mins === 19 * 60 + 30 ? LAST_TITLE : REG_TITLE };
      }
      return null;
    }
    // default: sa_7 (7:00am-5:00pm)
    if (mins === 7 * 60 + 50) return { startMins: 7 * 60, endMins: mins, title: FIRST_TITLE };
    if (mins >= 8 * 60 + 10 && mins <= 11 * 60 + 50 && (mins - (7 * 60 + 50)) % 20 === 0) return { startMins: mins - 20, endMins: mins, title: REG_TITLE };
    if (mins >= 13 * 60 + 20 && mins <= 16 * 60 + 40 && m % 20 === 0) {
      return { startMins: mins - 20, endMins: mins, title: mins === 16 * 60 + 40 ? LAST_TITLE : REG_TITLE };
    }
    return null;
  };

  const flowKeyForUser = (u, rosterWt) => {
    const wt = String(rosterWt || u.working_time || "").toLowerCase().replace(/[\s.–—]/g, "");
    if (wt.includes("9:00") || wt.includes("9am") || wt.includes("20:00") || wt.includes("8:00pm")) return "commando";
    if (wt.includes("6:30") || wt.includes("4:30pm") || wt.includes("16:30")) return "sa_630";
    if (wt.includes("7:30")) return "sa";
    return "sa_7";
  };

  const activeFlowMap = new Map();
  for (const fk of ["sa_630", "sa_7", "sa", "commando"]) {
    const w = windowForFlowAt(fk, totalMins);
    if (w) activeFlowMap.set(fk, w);
  }
  if (!activeFlowMap.size) return;

  const [prefs, hol] = await Promise.all([
    db.prepare(`SELECT * FROM monitoring_preferences WHERE id = 1`).first(),
    db.prepare(`SELECT id FROM public_holidays WHERE holiday_date = ? LIMIT 1`).bind(today).first(),
  ]);
  const nowIso = formatLocalISO(now);
  if (hol) return;
  if (prefs && (!prefs.alerts_enabled || prefs.missing_report_followup_enabled === 0)) return;
  if (prefs?.bot_paused_until && prefs.bot_paused_until > nowIso) return;

  const minStartMins = Math.min(...[...activeFlowMap.values()].map((w) => w.startMins));
  const winEndDt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute, 0));
  const earliestStartDt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Math.floor(minStartMins / 60), minStartMins % 60, 0));
  const graceStart = formatLocalISO(new Date(earliestStartDt.getTime() - 5 * 60 * 1000));
  const graceEnd = formatLocalISO(winEndDt);
  const winStartIso = formatLocalISO(earliestStartDt);
  const winEndIso = formatLocalISO(winEndDt);

  const todayStart = `${today}T00:00:00`;
  const [groupsRes, usersRes, pinsRes, repsRes, ctrlRes, missCntRes, rosterWtRes, grpCtrlRes] = await db.batch([
    db.prepare(`SELECT group_id, group_name FROM telegram_groups WHERE is_active = 1 AND group_id < 0`),
    db.prepare(
      `SELECT * FROM sa_users
       WHERE is_from_list = 1 AND group_id < 0
         AND (alert_active_from IS NULL OR alert_active_from <= ?)
         AND (alert_paused_until IS NULL OR alert_paused_until < ? OR (alert_pause_start IS NOT NULL AND alert_pause_start > ?))`
    ).bind(winStartIso, winStartIso, winEndIso),
    db.prepare(`SELECT group_id, telegram_user_id, MAX(pinned_at) AS last_at FROM pin_history WHERE group_id < 0 AND pinned_at >= ? AND pinned_at <= ? GROUP BY group_id, telegram_user_id`).bind(graceStart, graceEnd),
    db.prepare(`SELECT group_id, telegram_user_id, MAX(submitted_at) AS last_at FROM sale_photo_reports WHERE group_id < 0 AND submitted_at >= ? AND submitted_at <= ? GROUP BY group_id, telegram_user_id`).bind(graceStart, graceEnd),
    db.prepare(`SELECT region, name, username, user_id FROM regional_controllers`),
    db.prepare(`SELECT group_id, telegram_user_id, COUNT(*) AS c FROM missing_sale_photo_alerts WHERE missed_at >= ? GROUP BY group_id, telegram_user_id`).bind(todayStart),
    db.prepare(`SELECT telegram_user_id, working_time FROM sa_list WHERE is_deleted = 0 AND is_active = 1 AND telegram_user_id IS NOT NULL`),
    db.prepare(`SELECT group_code, name, username, user_id FROM controller_group_assignments`),
  ]);

  const pinLastMap = new Map((pinsRes.results || []).map((r) => [`${r.group_id}|${r.telegram_user_id}`, String(r.last_at || "")]));
  const repLastMap = new Map((repsRes.results || []).map((r) => [`${r.group_id}|${r.telegram_user_id}`, String(r.last_at || "")]));
  const rosterWtMap = new Map((rosterWtRes.results || []).map((r) => [Number(r.telegram_user_id), r.working_time || ""]));
  const DEFAULT_CONTROLLERS_BY_REGION = {
    R1: [
      { name: "Sovannry On CE(R1)", username: "OnSovannry", user_id: 827319746 },
      { name: "Sum Voleak (R1)", username: "im_voleak", user_id: 655365866 },
    ],
    R2: [{ name: "Rathchantha Nøp (R2)", username: "Rathchantha_Np", user_id: 1488407142 }],
    R3: [{ name: "SAMNANG-CE(R3)", username: "Nang230526", user_id: 5958360537 }],
    R4: [{ name: "Noeum Makly CE (R4)", username: "Makly009", user_id: 1037692560 }],
    R5: [{ name: "Chan Sela CE(R5)", username: "chan_sela", user_id: 672970722 }],
    R6: [{ name: "Maneth Houth CE (R6-R7)", username: "", user_id: 927032371 }],
    R7: [{ name: "Maneth Houth CE (R6-R7)", username: "", user_id: 927032371 }],
    R8: [{ name: "Noeum Makly CE (R4)", username: "Makly009", user_id: 1037692560 }],
  };
  const CONTROLLER_TOPIC_BY_REGION = { R1: 306, R2: 300, R3: 306, R4: 303, R5: 2, R6: 309, R7: 309, R8: 303 };
  const ctrlByRegion = new Map();
  for (const c of ctrlRes.results || []) {
    const reg = String(c.region || "").toUpperCase();
    if (!ctrlByRegion.has(reg)) ctrlByRegion.set(reg, []);
    ctrlByRegion.get(reg).push(c);
  }
  for (const [reg, list] of Object.entries(DEFAULT_CONTROLLERS_BY_REGION)) {
    if (!ctrlByRegion.has(reg)) ctrlByRegion.set(reg, list);
  }
  const ctrlByGroup = new Map();
  for (const c of grpCtrlRes?.results || []) {
    const code = String(c.group_code || "").trim().toUpperCase();
    if (!code) continue;
    if (!ctrlByGroup.has(code)) ctrlByGroup.set(code, []);
    ctrlByGroup.get(code).push(c);
  }
  const missTodayMap = new Map();
  for (const m of missCntRes.results || []) {
    missTodayMap.set(`${m.group_id}|${m.telegram_user_id}`, Number(m.c || 0));
  }
  const usersByGroup = new Map();
  for (const u of usersRes.results || []) {
    if (!usersByGroup.has(u.group_id)) usersByGroup.set(u.group_id, []);
    usersByGroup.get(u.group_id).push(u);
  }

  const escHtml = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const fmtAmPm = (dt) => {
    const h24 = dt.getUTCHours();
    const ampm = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 || 12;
    return `${pad2(h12)}:${pad2(dt.getUTCMinutes())} ${ampm}`;
  };
  const fmtDateDMY = (dt) => `${pad2(dt.getUTCDate())}/${pad2(dt.getUTCMonth() + 1)}/${dt.getUTCFullYear()}`;
  const posLabel = (u) => {
    const raw = String(u.position || "SA").trim().toLowerCase().replace(/[_-]/g, " ");
    if (raw.includes("leader")) return "SA Team Leader";
    if (raw.includes("commando") || raw.includes("cammondo")) return "Commando";
    return "SA";
  };
  const dateDMY = fmtDateDMY(winEndDt);
  const controllerGroupId = prefs?.controller_alert_group_id || -1004464440125;
  const sendControllerCopy = (!prefs || prefs.controller_alerts_enabled !== 0) && Boolean(controllerGroupId);

  const insertStmts = [];
  const groupMessages = [];
  const topicBuckets = new Map(); // topicKey -> { topicId, ctrlNames, blocks: [] }

  for (const g of groupsRes.results || []) {
    if (isControlGroup(g.group_id, g.group_name, controllerGroupId)) continue;
    const members = usersByGroup.get(g.group_id) || [];
    // Group missing members by their exact shift window (startMins + title)
    const missingByWin = new Map();
    for (const u of members) {
      const fk = flowKeyForUser(u, rosterWtMap.get(Number(u.telegram_user_id)));
      const win = activeFlowMap.get(fk);
      if (!win) continue; // User's working_time shift is not due at this minute
      const wStartDt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Math.floor(win.startMins / 60), win.startMins % 60, 0));
      const uGraceStart = formatLocalISO(new Date(wStartDt.getTime() - 5 * 60 * 1000));
      const k = `${g.group_id}|${u.telegram_user_id}`;
      const hasPin = (pinLastMap.get(k) || "") >= uGraceStart;
      const hasRep = (repLastMap.get(k) || "") >= uGraceStart;
      if (hasPin && hasRep) continue;
      const wKey = `${win.startMins}|${win.title}`;
      if (!missingByWin.has(wKey)) missingByWin.set(wKey, { win, wStartDt, users: [] });
      missingByWin.get(wKey).users.push(u);
    }
    if (!missingByWin.size) continue;

    const reg = String(regionFromGroup(g.group_name) || "").toUpperCase();
    const gDealer = normalizeDealerCode("", g.group_name);
    const ctrls =
      ctrlByGroup.get(gDealer) ||
      ctrlByGroup.get(String(g.group_name || "").trim().toUpperCase()) ||
      ctrlByRegion.get(reg) ||
      [];
    const fmtCtrl = (c) => {
      const cname = escHtml(c.name || "");
      const uname = String(c.username || "").replace(/^@/, "").trim();
      const uid = Number(c.user_id || 0);
      if (uid > 0) {
        return uname ? `${cname} | <a href="tg://user?id=${uid}">@${escHtml(uname)}</a>` : `<a href="tg://user?id=${uid}">${cname}</a>`;
      }
      return uname ? `${cname} | @${escHtml(uname)}` : cname;
    };
    const ctrlLine =
      ctrls.length === 1
        ? `Controller: ${fmtCtrl(ctrls[0])}`
        : ctrls.length > 1
        ? `Controllers:\n${ctrls.map((c, idx) => `${idx + 1}. ${fmtCtrl(c)}`).join("\n")}`
        : `Controller: ${escHtml(reg || "Regional Controller")}`;

    for (const { win, wStartDt, users: missing } of missingByWin.values()) {
      const uWinStartIso = formatLocalISO(wStartDt);
      const timeRange = `${fmtAmPm(wStartDt)} - ${fmtAmPm(winEndDt)}`;
      const lines = [
        win.title,
        ``,
        `Date: ${dateDMY}`,
        `Group: ${escHtml(g.group_name)}`,
        `Time Submitted: ${timeRange}`,
        `Total: ${missing.length}`,
        ``,
        ctrlLine,
        ``,
      ];
      const topicLines = [`• <b>${escHtml(g.group_name || String(g.group_id))}</b> (${missing.length}):`];
      for (let idx = 0; idx < missing.length; idx++) {
        const u = missing[idx];
        const tid = Number(u.telegram_user_id || 0);
        const uname = String(u.Username || "").replace(/^@/, "").trim();
        const mention =
          tid > 0
            ? `<a href="tg://user?id=${tid}">${uname ? `@${escHtml(uname)}` : "Mention user"}</a>`
            : uname
            ? `<a href="https://t.me/${escHtml(uname)}">@${escHtml(uname)}</a>`
            : "No username";
        const missCount = (missTodayMap.get(`${g.group_id}|${u.telegram_user_id}`) || 0) + 1;
        if (MEM_MISSED_TODAY.size > 3000) MEM_MISSED_TODAY.clear();
        MEM_MISSED_TODAY.add(`${today}:${g.group_id}:${u.telegram_user_id}`);
        lines.push(`${idx + 1}. ${posLabel(u)} | ${escHtml(u.Name || "")} | ${mention} : ${missCount}ដង`);
        topicLines.push(`  - ${escHtml(u.Name || "")} · <code>${u.telegram_user_id}</code>`);
        insertStmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO missing_sale_photo_alerts
               (telegram_user_id, group_id, group_name, name, username, region, dealer, position, missed_at, window_start, window_end)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(u.telegram_user_id, g.group_id, g.group_name, u.Name, u.Username || null, u.region || null, u.dealer || null, u.position || "SA", nowIso, uWinStartIso, winEndIso)
        );
      }
      groupMessages.push({ chat_id: g.group_id, text: lines.join("\n") });

      if (sendControllerCopy) {
        const topicId = CONTROLLER_TOPIC_BY_REGION[reg] || null;
        const tKey = String(topicId || "main");
        const ctrlNames = ctrls.map((c) => c.name).filter(Boolean).join(", ") || reg || "Regional Controller";
        const win24 = `${dateDMY} ${pad2(wStartDt.getUTCHours())}:${pad2(wStartDt.getUTCMinutes())}–${pad2(hour)}:${pad2(minute)}`;
        if (!topicBuckets.has(tKey)) {
          topicBuckets.set(tKey, { topicId, ctrlNames, win24, totalMissing: 0, blocks: [] });
        }
        const b = topicBuckets.get(tKey);
        b.totalMissing += missing.length;
        b.blocks.push(topicLines.join("\n"));
      }
    }
  }

  // 1. Save ALL missing alerts to D1 in batches first (0 fetch subrequests)
  for (let i = 0; i < insertStmts.length; i += 50) {
    await db.batch(insertStmts.slice(i, i + 50)).catch(() => {});
  }

  // 2. Send 1 combined summary per Controller Topic (max ~5 subrequests)
  let subreqBudget = 46;
  if (sendControllerCopy) {
    for (const bucket of topicBuckets.values()) {
      if (subreqBudget <= 0) break;
      let summary =
        `⚠️ <b>Missing report · ${escHtml(bucket.ctrlNames)}</b>\n` +
        `Window: ${bucket.win24}\n` +
        `Total Missing: <b>${bucket.totalMissing}</b> (${bucket.blocks.length} groups)\n`;
      for (const blk of bucket.blocks) {
        if (summary.length + blk.length + 2 > 3900) {
          summary += "\n…More groups omitted from this message.";
          break;
        }
        summary += `\n${blk}`;
      }
      const topicPayload = {
        chat_id: controllerGroupId,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        text: summary,
      };
      if (bucket.topicId) topicPayload.message_thread_id = bucket.topicId;
      await tgCall(env, "sendMessage", topicPayload).catch(() => {});
      subreqBudget -= 1;
    }
  }

  // 3. Send group alerts within remaining subrequest budget (stays strictly < 50 total)
  for (const gm of groupMessages) {
    if (subreqBudget <= 0) break;
    await tgCall(env, "sendMessage", {
      chat_id: gm.chat_id,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      text: gm.text,
    }).catch(() => {});
    subreqBudget -= 1;
  }
}
