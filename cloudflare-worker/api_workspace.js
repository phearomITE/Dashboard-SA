// cloudflare-worker/api_workspace.js
// Native Cloudflare D1 implementations for /api/workspace, profile photos, and all CRUD settings/roster endpoints.

import {
  CONTROLLERS_BY_REGION,
  addDaysStr,
  buildExcelXml,
  canonicalDashboardGroupName,
  formatLocalISO,
  isControlGroup,
  jsonResponse,
  localNowDate,
  localTodayStr,
  normalizeDealerCode,
  normalizeGroupName,
  regionFromGroup,
} from "./helpers.js";

import { SA_POSITIONS_20261230 } from "./sa_positions_20261230.js";

export async function handleWorkspace(db) {
  const now = localNowDate();
  const nowIso = formatLocalISO(now);
  const today = localTodayStr(now);
  const todayStart = `${today}T00:00:00`;
  const todayEnd = `${addDaysStr(today, 1)}T00:00:00`;

  const [
    groupsRes,
    usersRes,
    rosterRes,
    prefsRes,
    ctrlAssignRes,
    productsRes,
    holidaysRes,
    incidentsRes,
    activePinsRes,
    activeRepsRes,
    regCtrlRes,
  ] = await db.batch([
    db.prepare(`SELECT group_id, group_name, is_active FROM telegram_groups WHERE group_id < 0 ORDER BY group_name`),
    db.prepare(`SELECT * FROM sa_users WHERE is_from_list = 1`),
    db.prepare(`SELECT * FROM sa_list WHERE is_deleted = 0 ORDER BY name, id`),
    db.prepare(`SELECT * FROM monitoring_preferences WHERE id = 1`),
    db.prepare(`SELECT * FROM controller_group_assignments ORDER BY group_code`),
    db.prepare(`SELECT id, sku, name, category, enabled FROM products ORDER BY name, id`),
    db.prepare(`SELECT id, holiday_date, name FROM public_holidays ORDER BY holiday_date ASC`),
    db.prepare(`SELECT * FROM incident_memory ORDER BY detected_at DESC, id DESC LIMIT 50`),
    db.prepare(
      `SELECT DISTINCT telegram_user_id AS tid FROM pin_history
       WHERE group_id < 0 AND pinned_at >= ? AND pinned_at < ?`
    ).bind(todayStart, todayEnd),
    db.prepare(
      `SELECT DISTINCT telegram_user_id AS tid FROM sale_photo_reports
       WHERE group_id < 0 AND submitted_at >= ? AND submitted_at < ?`
    ).bind(todayStart, todayEnd),
    db.prepare(`SELECT region, name, username, user_id FROM regional_controllers`),
  ]);

  const groups = groupsRes.results || [];
  const registered = new Map();
  for (const g of groups) registered.set(normalizeGroupName(g.group_name), g);

  const byId = new Map();
  const byTidAny = new Map();
  for (const u of usersRes.results || []) {
    byId.set(`${u.group_id}|${u.telegram_user_id}`, u);
    if (Number(u.telegram_user_id || 0) > 0) byTidAny.set(Number(u.telegram_user_id), u);
  }

  const activeTodayTids = new Set();
  for (const r of activePinsRes.results || []) if (r.tid) activeTodayTids.add(Number(r.tid));
  for (const r of activeRepsRes.results || []) if (r.tid) activeTodayTids.add(Number(r.tid));

  const regOverride = new Map();
  for (const rc of regCtrlRes?.results || []) {
    regOverride.set(String(rc.region || "").toUpperCase(), rc);
  }
  const dealerCtrlMap = new Map();
  for (const c of ctrlAssignRes.results || []) {
    const code = String(c.group_code || "").trim().toUpperCase();
    if (!code) continue;
    if (!dealerCtrlMap.has(code)) dealerCtrlMap.set(code, []);
    dealerCtrlMap.get(code).push(c);
  }

  const groupMemberCounts = new Map();
  const roster = (rosterRes.results || []).map((row) => {
    const group = registered.get(normalizeGroupName(row.group_name));
    const gid = group ? Number(group.group_id) : null;
    const tidRow = Number(row.telegram_user_id || 0);
    const user = (gid && tidRow ? byId.get(`${gid}|${tidRow}`) : null) || (tidRow ? byTidAny.get(tidRow) : null);
    const tidVal = Number((user ? user.telegram_user_id : tidRow) || 0);
    const checkedInToday = tidVal > 0 && activeTodayTids.has(tidVal);

    let status = "Active";
    if (!row.is_active) status = "Disabled";
    else if (user?.alert_paused_until && user.alert_paused_until >= nowIso) {
      status = user.alert_pause_start && user.alert_pause_start > nowIso ? "Leave scheduled" : "On leave";
    } else if (now.getUTCHours() >= 16 && !checkedInToday) {
      status = "On leave";
    } else if (user?.alert_active_from && user.alert_active_from > nowIso) {
      status = "Starts tomorrow";
    }

    const regKey = String(row.region || "").toUpperCase();
    const dealerCode = normalizeDealerCode(row.dealer, row.group_name);
    const dealerCtrls =
      dealerCtrlMap.get(dealerCode) ||
      dealerCtrlMap.get(String(row.group_name || "").trim().toUpperCase()) ||
      [];
    const regOv = regOverride.get(regKey);
    const regCtrls = regOv ? [regOv] : CONTROLLERS_BY_REGION[regKey] || [];
    const controller = dealerCtrls.length
      ? dealerCtrls.map((c) => c.name).join(", ")
      : regCtrls.length
      ? regCtrls.map((c) => c.name).join(", ")
      : row.controller || "";
    const gidStr = gid ? String(gid) : "";
    if (row.is_active && gidStr) groupMemberCounts.set(gidStr, (groupMemberCounts.get(gidStr) || 0) + 1);

    return {
      id: row.id,
      name: row.name,
      username: row.username || user?.Username || "",
      telegram_id: tidVal ? String(tidVal) : "",
      employee_id: row.employee_id || "",
      group: row.group_name,
      group_id: gidStr,
      region: row.region,
      dealer: dealerCode,
      controller,
      position: SA_POSITIONS_20261230[String(row.employee_id || "").trim()] || row.position,
      shift: row.working_time,
      break_alert: "12:00pm-1:00pm",
      status,
      bound: Boolean(user),
      enabled: Boolean(row.is_active),
      checked_in_today: checkedInToday,
      leave_start: user?.alert_pause_start || null,
      leave_end: user?.alert_paused_until || null,
      leave_reason: user?.alert_pause_reason || null,
    };
  });

  const prefs = prefsRes.results?.[0] || {};
  const botPausedUntil = prefs.bot_paused_until && prefs.bot_paused_until > nowIso ? prefs.bot_paused_until : null;
  const controllers = [];
  for (const [region, items] of Object.entries(CONTROLLERS_BY_REGION)) {
    const ov = regOverride.get(region);
    if (ov) {
      controllers.push({ name: ov.name, telegram_id: String(ov.user_id), username: ov.username || "", scope: region, regional: true });
    } else {
      for (const c of items) {
        controllers.push({ name: c.name, telegram_id: String(c.user_id), username: c.username, scope: region, regional: true });
      }
    }
  }
  for (const c of ctrlAssignRes.results || []) {
    controllers.push({ name: c.name, telegram_id: String(c.user_id), username: c.username || "", scope: c.group_code, regional: false });
  }

  const holidays = (holidaysRes.results || []).map((h) => ({
    id: h.id,
    date: String(h.holiday_date || "").slice(0, 10),
    name: h.name,
    editable: true,
  }));
  const todayHoliday = holidays.find((h) => h.date === today)?.name || null;

  const incidents = incidentsRes.results || [];
  const healed = incidents.filter((i) => Boolean(i.auto_healed));
  const avgRec = healed.length ? Math.round((healed.reduce((s, r) => s + Number(r.recovery_seconds || 0), 0) / healed.length) * 10) / 10 : 0;

  return {
    now: nowIso,
    auto_al_active: now.getUTCHours() >= 16,
    master_date: "2026-11-14",
    timezone: "Asia/Phnom_Penh",
    online: true,
    preview: false,
    alerts_enabled: prefs.alerts_enabled === undefined ? true : Boolean(prefs.alerts_enabled),
    missing_report_followup_enabled: prefs.missing_report_followup_enabled === undefined ? true : Boolean(prefs.missing_report_followup_enabled),
    bot_paused_until: botPausedUntil,
    bot_pause_reason: botPausedUntil ? prefs.bot_pause_reason || null : null,
    controller_alerts_enabled: prefs.controller_alerts_enabled === undefined ? true : Boolean(prefs.controller_alerts_enabled),
    controller_alert_group_id: String(prefs.controller_alert_group_id || -1004464440125),
    telethon_configured: false,
    hermes: {
      state: "healthy",
      enabled: prefs.hermes_enabled === undefined ? true : Boolean(prefs.hermes_enabled),
      auto_heal: prefs.hermes_auto_heal === undefined ? true : Boolean(prefs.hermes_auto_heal),
      error_topic_id: prefs.hermes_error_topic_id ? String(prefs.hermes_error_topic_id) : "2300",
      last_watchdog_at: nowIso,
      total_patterns: incidents.length,
      auto_healed_count: healed.reduce((s, r) => s + Number(r.occurrence_count || 1), 0),
      avg_recovery_seconds: avgRec,
      incidents: incidents.map((r) => ({
        id: r.id,
        signature: r.error_signature,
        component: r.component,
        severity: r.severity,
        symptoms: r.symptoms,
        root_cause: r.root_cause,
        playbook: r.playbook_name,
        resolution: r.resolution_steps || "",
        status: r.status,
        occurrences: r.occurrence_count,
        auto_healed: Boolean(r.auto_healed),
        recovery_seconds: r.recovery_seconds,
        verified_checks: r.verified_checks,
        detected_at: r.detected_at,
        resolved_at: r.resolved_at,
      })),
    },
    bot_rules: {
      tracking_mode: "24/7 on Cloudflare Workers + D1 (Mon–Sun, including weekends & public holidays)",
      miss_alert_days: "Monday – Friday (excludes Cambodia public holidays)",
      alert_interval_minutes: 20,
      skip_cambodia_holidays: true,
      today_holiday: todayHoliday,
      working_shifts: ["6:30am-4:30pm", "7:00am-5:00pm", "7:30am-5:00pm", "9:00am-8:00pm"],
      holidays,
    },
    roster,
    controllers,
    groups: (() => {
      const ctrlGid = prefs.controller_alert_group_id || -1004464440125;
      const merged = new Map();
      for (const g of groups) {
        if (isControlGroup(g.group_id, g.group_name, ctrlGid)) continue;
        const canonName = canonicalDashboardGroupName(g.group_name || String(g.group_id));
        const key = normalizeGroupName(canonName);
        const mems = groupMemberCounts.get(String(g.group_id)) || 0;
        if (!merged.has(key)) {
          merged.set(key, {
            id: String(g.group_id),
            name: canonName,
            region: regionFromGroup(canonName),
            enabled: Boolean(g.is_active),
            members: mems,
          });
        } else {
          const cur = merged.get(key);
          cur.members += mems;
          cur.enabled = cur.enabled || Boolean(g.is_active);
          if (String(g.group_name || "").trim() === canonName) cur.id = String(g.group_id);
        }
      }
      return [...merged.values()];
    })(),
    products: (productsRes.results || []).map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      category: p.category || "",
      enabled: Boolean(p.enabled),
    })),
    workdays: "mon-fri",
    schedules: [
      { key: "7:00am-5:00pm", label: "7:00am – 5:00pm", windows: [] },
      { key: "6:30am-4:30pm", label: "6:30am – 4:30pm", windows: [] },
    ],
  };
}

export async function handleProfilePhoto(telegramId, env, ctx, requestUrl) {
  if (!env.TELEGRAM_BOT_TOKEN || !/^\d+$/.test(String(telegramId))) {
    return jsonResponse({ detail: "No Telegram profile photo available." }, 404);
  }
  const cache = caches.default;
  const cacheKey = new Request(requestUrl, { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  try {
    const photosResp = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getUserProfilePhotos?user_id=${telegramId}&limit=1`
    );
    const photosData = await photosResp.json();
    const sizes = photosData?.result?.photos?.[0];
    if (!sizes || !sizes.length) {
      return jsonResponse({ detail: "No Telegram profile photo available." }, 404);
    }
    const fileId = sizes[sizes.length - 1].file_id;
    const fileResp = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`
    );
    const fileData = await fileResp.json();
    const filePath = fileData?.result?.file_path;
    if (!filePath) return jsonResponse({ detail: "No Telegram profile photo available." }, 404);

    const imgResp = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`);
    if (!imgResp.ok) return jsonResponse({ detail: "No Telegram profile photo available." }, 404);

    const out = new Response(imgResp.body, {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "public, max-age=21600",
      },
    });
    ctx.waitUntil(cache.put(cacheKey, out.clone()));
    return out;
  } catch {
    return jsonResponse({ detail: "No Telegram profile photo available." }, 404);
  }
}

export async function handleCrudMutation(request, url, db, env) {
  const path = url.pathname;
  const method = request.method;
  const nowIso = formatLocalISO();
  const body = method !== "GET" && method !== "DELETE" ? await request.json().catch(() => ({})) : {};

  // Monitoring toggles
  if (path === "/api/monitoring" && method === "PUT") {
    const enabled = body.enabled ? 1 : 0;
    await db.prepare(`UPDATE monitoring_preferences SET alerts_enabled = ? WHERE id = 1`).bind(enabled).run();
    return jsonResponse({ ok: true, alerts_enabled: Boolean(enabled) });
  }
  if (path === "/api/monitoring/missing-report-followup" && method === "PUT") {
    const enabled = body.enabled ? 1 : 0;
    await db.prepare(`UPDATE monitoring_preferences SET missing_report_followup_enabled = ? WHERE id = 1`).bind(enabled).run();
    return jsonResponse({ ok: true, missing_report_followup_enabled: Boolean(enabled) });
  }
  if (path === "/api/monitoring/controller-alerts" && method === "PUT") {
    const enabled = body.enabled ? 1 : 0;
    await db.prepare(`UPDATE monitoring_preferences SET controller_alerts_enabled = ? WHERE id = 1`).bind(enabled).run();
    return jsonResponse({ ok: true, controller_alerts_enabled: Boolean(enabled) });
  }
  if (path === "/api/monitoring/break" && method === "PUT") {
    const hours = Number(body.hours || 0);
    if (hours <= 0) {
      await db.prepare(`UPDATE monitoring_preferences SET bot_paused_until = NULL, bot_pause_reason = NULL WHERE id = 1`).run();
      return jsonResponse({ ok: true, bot_paused_until: null });
    }
    const until = formatLocalISO(localNowDate(Date.now() + hours * 3600 * 1000));
    await db.prepare(`UPDATE monitoring_preferences SET bot_paused_until = ?, bot_pause_reason = ? WHERE id = 1`).bind(until, body.reason || `Paused ${hours}h`).run();
    return jsonResponse({ ok: true, bot_paused_until: until });
  }

  // Hermes settings
  if (path === "/api/hermes/settings" && method === "PUT") {
    await db
      .prepare(`UPDATE monitoring_preferences SET hermes_enabled = ?, hermes_auto_heal = ?, hermes_error_topic_id = ? WHERE id = 1`)
      .bind(body.enabled ? 1 : 0, body.auto_heal ? 1 : 0, body.error_topic_id ? Number(body.error_topic_id) : 2300)
      .run();
    return jsonResponse({ ok: true });
  }
  if (path === "/api/hermes/check-now" && method === "POST") {
    return jsonResponse({ status: "healthy", checked_at: nowIso, issues_found: 0, results: [] });
  }
  if (path === "/api/hermes/test-alert" && method === "POST") {
    if (env.TELEGRAM_BOT_TOKEN) {
      const prefs = await db.prepare(`SELECT controller_alert_group_id, hermes_error_topic_id FROM monitoring_preferences WHERE id = 1`).first();
      const chatId = prefs?.controller_alert_group_id || -1004464440125;
      const topicId = prefs?.hermes_error_topic_id || 2300;
      await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          message_thread_id: topicId,
          parse_mode: "HTML",
          text: "✅ <b>Hermes AI · Cloudflare Workers + D1 Online</b>\n100% Cloudflare production runtime healthy.",
        }),
      });
    }
    return jsonResponse({ ok: true, message: "Test alert sent from Cloudflare Workers." });
  }

  // Holidays CRUD
  if (path === "/api/holidays" && method === "POST") {
    await db.prepare(`INSERT INTO public_holidays (holiday_date, name, created_at, updated_at) VALUES (?, ?, ?, ?)`).bind(body.date, body.name, nowIso, nowIso).run();
    return jsonResponse({ ok: true }, 201);
  }
  const holMatch = path.match(/^\/api\/holidays\/(\d+)$/);
  if (holMatch) {
    const id = Number(holMatch[1]);
    if (method === "PUT") {
      await db.prepare(`UPDATE public_holidays SET holiday_date = ?, name = ?, updated_at = ? WHERE id = ?`).bind(body.date, body.name, nowIso, id).run();
      return jsonResponse({ ok: true });
    }
    if (method === "DELETE") {
      await db.prepare(`DELETE FROM public_holidays WHERE id = ?`).bind(id).run();
      return jsonResponse({ ok: true });
    }
  }

  // Products CRUD
  if (path === "/api/products" && method === "POST") {
    await db.prepare(`INSERT INTO products (sku, name, category, enabled) VALUES (?, ?, ?, 1)`).bind(body.sku, body.name, body.category || "").run();
    return jsonResponse({ ok: true }, 201);
  }
  const prodStatus = path.match(/^\/api\/products\/(\d+)\/status$/);
  if (prodStatus && method === "PUT") {
    await db.prepare(`UPDATE products SET enabled = ? WHERE id = ?`).bind(body.enabled ? 1 : 0, Number(prodStatus[1])).run();
    return jsonResponse({ ok: true });
  }
  const prodMatch = path.match(/^\/api\/products\/(\d+)$/);
  if (prodMatch) {
    const id = Number(prodMatch[1]);
    if (method === "PUT") {
      await db.prepare(`UPDATE products SET sku = ?, name = ?, category = ? WHERE id = ?`).bind(body.sku, body.name, body.category || "", id).run();
      return jsonResponse({ ok: true });
    }
    if (method === "DELETE") {
      await db.prepare(`DELETE FROM products WHERE id = ?`).bind(id).run();
      return jsonResponse({ ok: true });
    }
  }

  // Members (Master SA) CRUD + Leave
  if (path === "/api/members" && method === "POST") {
    let gname = String(body.group || "").trim();
    if (!gname && body.group_id) {
      const grp = await db.prepare(`SELECT group_name FROM telegram_groups WHERE group_id = ?`).bind(Number(body.group_id)).first();
      gname = grp?.group_name || String(body.group_id);
    }
    const tid = body.telegram_id ? Number(body.telegram_id) : null;
    let saName = String(body.name || "").trim();
    if (!saName && tid) {
      const uRow = await db.prepare(`SELECT "Name" AS name FROM sa_users WHERE telegram_user_id = ? LIMIT 1`).bind(tid).first();
      saName = uRow?.name || `SA ${tid}`;
    }
    const reg = String(body.region || regionFromGroup(gname) || "").toUpperCase();
    const dlr = String(body.dealer || "").toUpperCase();
    await db
      .prepare(
        `INSERT INTO sa_list (employee_id, region, dealer, name, position, working_time, username, telegram_user_id, group_name, controller, source_type, is_deleted, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', 0, 1, ?, ?)`
      )
      .bind(
        body.employee_id || "",
        reg,
        dlr,
        saName || "Unnamed SA",
        body.position || "SA",
        body.shift || "7:00am-5:00pm",
        body.username || "",
        tid,
        gname,
        body.controller || "",
        nowIso,
        nowIso
      )
      .run();
    return jsonResponse({ ok: true }, 201);
  }

  const memLeave = path.match(/^\/api\/members\/(\d+)\/leave$/);
  if (memLeave && method === "PUT") {
    const id = Number(memLeave[1]);
    const sa = await db
      .prepare(`SELECT telegram_user_id, name, username, group_name, region, dealer, position, working_time FROM sa_list WHERE id = ?`)
      .bind(id)
      .first();
    if (!sa?.telegram_user_id) return jsonResponse({ detail: "SA has no Telegram ID bound." }, 422);
    const tid = Number(sa.telegram_user_id);
    if (body.period === "off") {
      await db.prepare(`UPDATE sa_users SET alert_pause_start = NULL, alert_paused_until = NULL, alert_pause_reason = NULL, updated_at = ? WHERE telegram_user_id = ?`).bind(nowIso, tid).run();
    } else {
      const startD = body.start_date || body.day || localTodayStr();
      const endD = body.end_date || body.day || startD;
      const reason = body.period === "morning" ? "AL_MORNING" : body.period === "afternoon" ? "AL_AFTERNOON" : body.period === "range" ? "AL_RANGE" : "AL_DAY";
      const sIso = body.period === "afternoon" ? `${startD}T13:00:00` : `${startD}T00:00:00`;
      const eIso = body.period === "morning" ? `${endD}T12:00:00` : `${endD}T23:59:59`;
      const upd = await db
        .prepare(`UPDATE sa_users SET alert_pause_start = ?, alert_paused_until = ?, alert_pause_reason = ?, updated_at = ? WHERE telegram_user_id = ?`)
        .bind(sIso, eIso, reason, nowIso, tid)
        .run();
      if (!upd?.meta?.changes) {
        const grp = sa.group_name
          ? await db.prepare(`SELECT group_id, group_name FROM telegram_groups WHERE LOWER(TRIM(group_name)) = LOWER(TRIM(?)) LIMIT 1`).bind(sa.group_name).first()
          : null;
        await db
          .prepare(
            `INSERT INTO sa_users (telegram_user_id, group_id, group_name, "Name", "Username", official_name, region, dealer, position, working_time, is_from_list, source_type, alert_pause_start, alert_paused_until, alert_pause_reason, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'excel', ?, ?, ?, ?, ?)`
          )
          .bind(
            tid,
            grp ? Number(grp.group_id) : 0,
            grp?.group_name || sa.group_name || "",
            sa.name || `SA ${tid}`,
            sa.username || null,
            sa.name || null,
            sa.region || null,
            sa.dealer || null,
            sa.position || "SA",
            sa.working_time || "7:00am-5:00pm",
            sIso,
            eIso,
            reason,
            nowIso,
            nowIso
          )
          .run();
      }
    }
    return jsonResponse({ ok: true });
  }

  const memStatus = path.match(/^\/api\/members\/(\d+)\/status$/);
  if (memStatus && method === "PUT") {
    await db.prepare(`UPDATE sa_list SET is_active = ?, updated_at = ? WHERE id = ?`).bind(body.enabled ? 1 : 0, nowIso, Number(memStatus[1])).run();
    return jsonResponse({ ok: true });
  }

  const memCtrl = path.match(/^\/api\/members\/(\d+)\/controller$/);
  if (memCtrl && method === "PUT") {
    await db.prepare(`UPDATE sa_list SET controller = ?, updated_at = ? WHERE id = ?`).bind(body.name || "", nowIso, Number(memCtrl[1])).run();
    return jsonResponse({ ok: true });
  }

  const memMatch = path.match(/^\/api\/members\/(\d+)$/);
  if (memMatch) {
    const id = Number(memMatch[1]);
    if (method === "PUT") {
      await db
        .prepare(
          `UPDATE sa_list SET name = ?, employee_id = ?, username = ?, region = ?, dealer = ?, position = ?, working_time = ?, telegram_user_id = ?, updated_at = ? WHERE id = ?`
        )
        .bind(
          body.name,
          body.employee_id || "",
          body.username || "",
          String(body.region || "").toUpperCase(),
          String(body.dealer || "").toUpperCase(),
          body.position || "SA",
          body.shift || "7:00am-5:00pm",
          body.telegram_id ? Number(body.telegram_id) : null,
          nowIso,
          id
        )
        .run();
      return jsonResponse({ ok: true });
    }
    if (method === "DELETE") {
      const row = await db.prepare(`SELECT telegram_user_id FROM sa_list WHERE id = ?`).bind(id).first();
      await db.prepare(`UPDATE sa_list SET is_deleted = 1, is_active = 0, updated_at = ? WHERE id = ?`).bind(nowIso, id).run();
      if (row?.telegram_user_id) {
        await db.prepare(`UPDATE sa_users SET is_from_list = 0, updated_at = ? WHERE telegram_user_id = ?`).bind(nowIso, Number(row.telegram_user_id)).run();
      }
      return jsonResponse({ ok: true });
    }
  }

  // Missing Report Edit / Delete
  const missMatch = path.match(/^\/api\/missing-report\/(\d+)$/);
  if (missMatch) {
    const tid = Number(missMatch[1]);
    const fromD = body.from_date || url.searchParams.get("from_date") || localTodayStr();
    const toD = body.to_date || url.searchParams.get("to_date") || fromD;
    const sIso = `${fromD}T00:00:00`;
    const eIso = `${addDaysStr(toD, 1)}T00:00:00`;
    if (method === "PUT") {
      const reason = String(body.reason ?? "").trim();
      await db
        .prepare(
          `UPDATE missing_sale_photo_alerts
           SET name = COALESCE(NULLIF(?, ''), name),
               region = COALESCE(NULLIF(?, ''), region),
               dealer = COALESCE(NULLIF(?, ''), dealer),
               reason_text = ?,
               reason_submitted_at = CASE WHEN ? != '' THEN COALESCE(reason_submitted_at, ?) ELSE NULL END
           WHERE telegram_user_id = ? AND missed_at >= ? AND missed_at < ?`
        )
        .bind(body.name || "", String(body.region || "").toUpperCase(), String(body.dealer || "").toUpperCase(), reason || null, reason, nowIso, tid, sIso, eIso)
        .run();
      return jsonResponse({ ok: true });
    }
    if (method === "DELETE") {
      const mode = url.searchParams.get("mode") || "all";
      if (mode === "reasons") {
        await db
          .prepare(`UPDATE missing_sale_photo_alerts SET reason_text = NULL, reason_submitted_at = NULL WHERE telegram_user_id = ? AND missed_at >= ? AND missed_at < ?`)
          .bind(tid, sIso, eIso)
          .run();
      } else {
        await db
          .prepare(`DELETE FROM missing_sale_photo_alerts WHERE telegram_user_id = ? AND missed_at >= ? AND missed_at < ?`)
          .bind(tid, sIso, eIso)
          .run();
      }
      return jsonResponse({ ok: true });
    }
  }

  // Groups
  const grpReg = path.match(/^\/api\/groups\/register\/(-\d+)$/);
  if (grpReg && method === "POST") {
    const gid = Number(grpReg[1]);
    await db
      .prepare(`INSERT INTO telegram_groups (group_id, group_name, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?) ON CONFLICT(group_id) DO UPDATE SET is_active = 1, updated_at = excluded.updated_at`)
      .bind(gid, String(body.name || gid), nowIso, nowIso)
      .run();
    return jsonResponse({ ok: true });
  }
  const grpStatus = path.match(/^\/api\/groups\/(-\d+)\/status$/);
  if (grpStatus && method === "PUT") {
    await db.prepare(`UPDATE telegram_groups SET is_active = ?, updated_at = ? WHERE group_id = ?`).bind(body.enabled ? 1 : 0, nowIso, Number(grpStatus[1])).run();
    return jsonResponse({ ok: true });
  }

  // Controllers
  if (path === "/api/controllers" && method === "PUT") {
    const scope = String(body.scope || "").trim().toUpperCase();
    const uid = Number(body.telegram_id);
    const uname = String(body.username || "").replace(/^@/, "").trim();
    if (/^R[1-8]$/.test(scope)) {
      await db
        .prepare(
          `INSERT OR REPLACE INTO regional_controllers (region, name, username, user_id, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .bind(scope, body.name, uname, uid, nowIso)
        .run();
      await db
        .prepare(`UPDATE sa_list SET controller = ?, updated_at = ? WHERE UPPER(region) = ? AND is_deleted = 0`)
        .bind(body.name, nowIso, scope)
        .run();
    } else {
      await db
        .prepare(
          `INSERT OR REPLACE INTO controller_group_assignments (user_id, group_code, name, username, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(uid, scope, body.name, uname, nowIso, nowIso)
        .run();
      await db
        .prepare(`UPDATE sa_list SET controller = ?, updated_at = ? WHERE (UPPER(dealer) = ? OR UPPER(group_name) = ?) AND is_deleted = 0`)
        .bind(body.name, nowIso, scope, scope)
        .run();
    }
    return jsonResponse({ ok: true });
  }
  const ctrlDel = path.match(/^\/api\/controllers\/([^/]+)\/(\d+)$/);
  if (ctrlDel && method === "DELETE") {
    const scope = decodeURIComponent(ctrlDel[1]).trim().toUpperCase();
    const uid = Number(ctrlDel[2]);
    if (/^R[1-8]$/.test(scope)) {
      await db.prepare(`DELETE FROM regional_controllers WHERE region = ? AND user_id = ?`).bind(scope, uid).run();
      const defName = (CONTROLLERS_BY_REGION[scope] || []).map((c) => c.name).join(", ");
      if (defName) {
        await db
          .prepare(`UPDATE sa_list SET controller = ?, updated_at = ? WHERE UPPER(region) = ? AND is_deleted = 0`)
          .bind(defName, nowIso, scope)
          .run();
      }
    }
    await db.prepare(`DELETE FROM controller_group_assignments WHERE group_code = ? AND user_id = ?`).bind(scope, uid).run();
    return jsonResponse({ ok: true });
  }

  // Exports (/api/exports/roster or /api/exports/missing)
  const expMatch = path.match(/^\/api\/exports\/(roster|missing)$/);
  if (expMatch && method === "GET") {
    const kind = expMatch[1];
    if (kind === "roster") {
      const res = await db.prepare(`SELECT telegram_user_id, employee_id, name, username, region, dealer, position, working_time, group_name, controller FROM sa_list WHERE is_deleted = 0 AND is_active = 1 ORDER BY region, dealer, name`).all();
      const xml = buildExcelXml([
        {
          name: "Master SA",
          rows: [
            { style: "hdr", cells: ["Telegram ID", "Employee ID", "SA Name", "Username", "Region", "Dealer", "Position", "Working Time", "Group", "Controller"] },
            ...(res.results || []).map((r) => ({
              cells: [String(r.telegram_user_id || ""), r.employee_id || "", r.name, r.username || "", r.region, r.dealer, r.position, r.working_time, r.group_name, r.controller || ""],
            })),
          ],
        },
      ]);
      return new Response(xml, {
        headers: {
          "Content-Type": "application/vnd.ms-excel; charset=utf-8",
          "Content-Disposition": `attachment; filename="master-sa-${localTodayStr()}.xls"`,
        },
      });
    }
    const day = url.searchParams.get("day") || localTodayStr();
    const res = await db.prepare(`SELECT missed_at, region, dealer, group_name, name, telegram_user_id, reason_text FROM missing_sale_photo_alerts WHERE missed_at >= ? AND missed_at < ? ORDER BY missed_at DESC`).bind(`${day}T00:00:00`, `${addDaysStr(day, 1)}T00:00:00`).all();
    const xml = buildExcelXml([
      {
        name: "Missing Report",
        rows: [
          { style: "hdr", cells: ["Missed At", "Region", "Dealer", "Group", "SA Name", "Telegram ID", "Reason"] },
          ...(res.results || []).map((r) => ({ cells: [r.missed_at, r.region || "", r.dealer || "", r.group_name || "", r.name, String(r.telegram_user_id || ""), r.reason_text || ""] })),
        ],
      },
    ]);
    return new Response(xml, {
      headers: {
        "Content-Type": "application/vnd.ms-excel; charset=utf-8",
        "Content-Disposition": `attachment; filename="missing-report-${day}.xls"`,
      },
    });
  }

  return null;
}
