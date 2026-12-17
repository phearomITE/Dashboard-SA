// cloudflare-worker/worker.js
// 100% Cloudflare-Native Dashboard-SA Production Worker (Workers + D1 + KV Static Assets + Telegram Webhook + Cron)
// Zero Render, Zero Aiven — $0/month on Cloudflare Free Tier.

import {
  handleActivity,
  handleAnalytics,
  handleLiveMap,
  handleMissingReport,
  handleReportDaily,
  handleReportDailyExport,
  handleReportDailyProducts,
  handleReportDailyProductsExport,
  handleRoadRoute,
} from "./api_reports.js";
import { handleAuthRoutes } from "./api_auth.js";
import { handleCrudMutation, handleProfilePhoto, handleWorkspace } from "./api_workspace.js";
import { jsonResponse } from "./helpers.js";
import { handleCronScheduled, handleTelegramWebhook, sendHermesAlert } from "./telegram_bot.js";

const ALL_TABLES = [
  "applied_sa_masters",
  "controller_group_assignments",
  "dealer_locations",
  "incident_memory",
  "missing_sale_photo_alerts",
  "monitoring_preferences",
  "pin_history",
  "products",
  "public_holidays",
  "regional_controllers",
  "sa_alert_exclusions",
  "sa_list",
  "sa_users",
  "sale_photo_reports",
  "telegram_groups",
  "voice_reason_history",
];

function contentTypeFor(path) {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js") || path.endsWith(".mjs")) return "application/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  if (path.endsWith(".woff2")) return "font/woff2";
  if (path.endsWith(".woff")) return "font/woff";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".ico")) return "image/x-icon";
  return "application/octet-stream";
}

async function serveStaticAsset(pathname, env) {
  if (!env.ASSETS_KV) return null;
  const key = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const isBinary = /\.(png|jpg|jpeg|woff2|woff|ico|webp)$/i.test(key);
  const val = await env.ASSETS_KV.get(key, isBinary ? "arrayBuffer" : "text");
  if (val === null) return null;
  const isImmutable = key.startsWith("assets/");
  return new Response(val, {
    status: 200,
    headers: {
      "Content-Type": contentTypeFor(key),
      "Cache-Control": isImmutable ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Powered-By": "Cloudflare-Workers-KV",
    },
  });
}

const EDGE_CACHEABLE_API = new Set([
  "/api/workspace",
  "/api/live-map",
  "/api/report-daily",
  "/api/report-daily/products",
  "/api/analytics",
  "/api/missing-report",
  "/api/activity",
]);

const MEM_API_CACHE = new Map();
let pendingReads = 0;
let pendingWrites = 0;
let lastUsageFlushMs = 0;

function wrapDbWithUsageTracker(db, env, ctx) {
  if (!db || !env.ASSETS_KV) return db;
  const recordMeta = (meta) => {
    if (!meta) return;
    pendingReads += Number(meta.rows_read || 0);
    pendingWrites += Number(meta.rows_written || 0);
  };
  const flushIfNeeded = () => {
    const now = Date.now();
    if (pendingReads === 0 && pendingWrites === 0) return;
    if (pendingReads < 50000 && pendingWrites < 500 && now - lastUsageFlushMs < 300000) return;
    const addR = pendingReads;
    const addW = pendingWrites;
    pendingReads = 0;
    pendingWrites = 0;
    lastUsageFlushMs = now;
    const key = `_d1_usage:${new Date().toISOString().slice(0, 10)}`;
    ctx.waitUntil(
      env.ASSETS_KV.get(key, "json")
        .then((cur) =>
          env.ASSETS_KV.put(
            key,
            JSON.stringify({
              rowsRead: Number(cur?.rowsRead || 0) + addR,
              rowsWritten: Number(cur?.rowsWritten || 0) + addW,
            }),
            { expirationTtl: 172800 }
          )
        )
        .catch(() => {})
    );
  };
  const wrapStmt = (stmt) =>
    new Proxy(stmt, {
      get(target, prop) {
        if (prop === "bind") {
          return (...args) => wrapStmt(target.bind(...args));
        }
        if (prop === "first" || prop === "all" || prop === "run") {
          return async (...args) => {
            const res = await target[prop](...args);
            recordMeta(res?.meta);
            flushIfNeeded();
            return res;
          };
        }
        return Reflect.get(target, prop);
      },
    });
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql) => wrapStmt(target.prepare(sql));
      }
      if (prop === "batch") {
        return async (stmts) => {
          const res = await target.batch(stmts);
          if (Array.isArray(res)) res.forEach((r) => recordMeta(r?.meta));
          flushIfNeeded();
          return res;
        };
      }
      return Reflect.get(target, prop);
    },
  });
}

async function cachedExportResponse(request, env, ctx, computeFn) {
  const snapKey = `_snap_exp:${new URL(request.url).pathname}`;
  try {
    const resp = await computeFn();
    if (resp && resp.ok && env.ASSETS_KV) {
      const cloned = resp.clone();
      ctx.waitUntil(
        cloned.text().then((txt) =>
          env.ASSETS_KV.put(
            snapKey,
            JSON.stringify({
              ct: resp.headers.get("Content-Type") || "application/vnd.ms-excel; charset=utf-8",
              cd: resp.headers.get("Content-Disposition") || 'attachment; filename="export.xls"',
              body: txt,
            }),
            { expirationTtl: 172800 }
          )
        ).catch(() => {})
      );
    }
    return resp;
  } catch (err) {
    if (env.ASSETS_KV) {
      const snap = await env.ASSETS_KV.get(snapKey, "json").catch(() => null);
      if (snap?.body) {
        return new Response(snap.body, {
          status: 200,
          headers: {
            "Content-Type": snap.ct || "application/vnd.ms-excel; charset=utf-8",
            "Content-Disposition": snap.cd || 'attachment; filename="export.xls"',
            "X-Edge-Cache": "STALE-D1-LIMIT",
          },
        });
      }
    }
    throw err;
  }
}

const MEM_SNAP_TS = new Map();

async function cachedApiJson(request, env, ctx, ttlSeconds, computeFn) {
  const nowMs = Date.now();
  const memKey = request.url;
  const pathname = new URL(request.url).pathname;
  const memHit = MEM_API_CACHE.get(memKey);
  if (memHit && memHit.exp > nowMs) {
    return new Response(memHit.body, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${ttlSeconds}`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "X-Powered-By": "Cloudflare-Workers-D1",
        "X-Edge-Cache": "MEM-HIT",
      },
    });
  }

  // L2: Shared Cloudflare KV cache + 48-hour Stale-While-D1-Limited snapshot
  const kvKey = `_api:${memKey}`;
  const snapKey = `_snap_latest:${pathname}`;
  let staleBody = memHit?.body || null;
  if (env.ASSETS_KV) {
    const highRead = await env.ASSETS_KV.get("_hermes:high_read_mode", "text").catch(() => null);
    if (highRead) ttlSeconds = Math.max(ttlSeconds, 300);
    const kvRaw = await env.ASSETS_KV.get(kvKey, "text").catch(() => null);
    if (kvRaw) {
      let bodyText = kvRaw;
      let isFresh = true;
      if (kvRaw.startsWith('{"__ts":')) {
        try {
          const parsed = JSON.parse(kvRaw);
          bodyText = parsed.body || "";
          isFresh = nowMs - Number(parsed.__ts || 0) < ttlSeconds * 1000;
        } catch {}
      }
      if (bodyText) {
        staleBody = bodyText;
        if (isFresh) {
          if (MEM_API_CACHE.size > 64) MEM_API_CACHE.clear();
          MEM_API_CACHE.set(memKey, { exp: nowMs + ttlSeconds * 1000, body: bodyText });
          return new Response(bodyText, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": `public, max-age=${ttlSeconds}`,
              "X-Content-Type-Options": "nosniff",
              "X-Frame-Options": "DENY",
              "X-Powered-By": "Cloudflare-Workers-D1",
              "X-Edge-Cache": "KV-HIT",
            },
          });
        }
      }
    }
  }

  try {
    const data = await computeFn();
    const body = JSON.stringify(data);
    if (MEM_API_CACHE.size > 64) MEM_API_CACHE.clear();
    MEM_API_CACHE.set(memKey, { exp: nowMs + ttlSeconds * 1000, body });
    if (env.ASSETS_KV) {
      const wrapped = JSON.stringify({ __ts: nowMs, body });
      // Store 48-hour snapshot so every page still renders even if D1 hits daily limit
      ctx.waitUntil(env.ASSETS_KV.put(kvKey, wrapped, { expirationTtl: 172800 }).catch(() => {}));
      const lastSnap = MEM_SNAP_TS.get(pathname) || 0;
      if (nowMs - lastSnap >= 900000) {
        MEM_SNAP_TS.set(pathname, nowMs);
        ctx.waitUntil(env.ASSETS_KV.put(snapKey, body, { expirationTtl: 172800 }).catch(() => {}));
      }
    }
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${ttlSeconds}`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "X-Powered-By": "Cloudflare-Workers-D1",
        "X-Edge-Cache": "MISS",
      },
    });
  } catch (err) {
    // D1 daily limit or transient outage: serve stale exact-URL or latest endpoint snapshot with HTTP 200!
    if (!staleBody && env.ASSETS_KV) {
      staleBody = await env.ASSETS_KV.get(snapKey, "text").catch(() => null);
    }
    if (staleBody) {
      if (MEM_API_CACHE.size > 64) MEM_API_CACHE.clear();
      MEM_API_CACHE.set(memKey, { exp: nowMs + 120000, body: staleBody });
      return new Response(staleBody, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=120",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
          "X-Powered-By": "Cloudflare-Workers-KV-Snapshot",
          "X-Edge-Cache": "STALE-D1-LIMIT",
        },
      });
    }
    throw err;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const db = wrapDbWithUsageTracker(env.DB, env, ctx);

    try {
      // 1. Health & Diagnostics
      if (path === "/healthz") {
        return jsonResponse({ status: "ok", runtime: "cloudflare-workers-d1" });
      }
      if (path === "/cf-health") {
        return jsonResponse({
          ok: true,
          service: "dashboard-sa-cloudflare-native",
          d1_bound: Boolean(env.DB),
          kv_bound: Boolean(env.ASSETS_KV),
          telegram_configured: Boolean(env.TELEGRAM_BOT_TOKEN),
          colo: request.cf?.colo || "unknown",
          time: new Date().toISOString(),
        });
      }
      if (path === "/cf-d1-status") {
        const stmts = ALL_TABLES.map((t) => env.DB.prepare(`SELECT '${t}' AS tbl, COUNT(*) AS cnt FROM "${t}"`));
        const results = await env.DB.batch(stmts);
        const counts = {};
        let totalRows = 0;
        for (const r of results) {
          const row = r.results?.[0];
          if (row) {
            counts[row.tbl] = Number(row.cnt || 0);
            totalRows += Number(row.cnt || 0);
          }
        }
        return jsonResponse({
          ok: true,
          database: "dashboard-sa-db",
          total_tables: ALL_TABLES.length,
          total_rows: totalRows,
          tables: counts,
          checked_at: new Date().toISOString(),
        });
      }
      if (path === "/cf-d1-sync" && method === "POST") {
        const token = request.headers.get("X-Sync-Secret") || "";
        if (!env.SYNC_SECRET || token !== env.SYNC_SECRET) {
          return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
        }
        const body = await request.json();
        const statements = Array.isArray(body?.statements) ? body.statements : [];
        if (!statements.length) return jsonResponse({ ok: true, executed: 0 });
        const prepared = statements.map((item) =>
          typeof item === "string"
            ? env.DB.prepare(item)
            : env.DB.prepare(item.sql).bind(...(Array.isArray(item.params) ? item.params : []))
        );
        const results = await env.DB.batch(prepared);
        return jsonResponse({
          ok: true, executed: prepared.length,
          changes: results.reduce((sum, result) => sum + Number(result.meta?.changes || 0), 0),
          rows_written: results.reduce((sum, result) => sum + Number(result.meta?.rows_written || 0), 0),
        });
      }
      if (path === "/cf-kv-upload" && method === "POST") {
        const token = request.headers.get("X-Sync-Secret") || "";
        if (!env.SYNC_SECRET || token !== env.SYNC_SECRET) {
          return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
        }
        const key = url.searchParams.get("key") || "";
        if (!key || !env.ASSETS_KV) return jsonResponse({ ok: false, error: "Missing key or ASSETS_KV" }, 400);
        const buf = await request.arrayBuffer();
        await env.ASSETS_KV.put(key, buf);
        return jsonResponse({ ok: true, key, bytes: buf.byteLength });
      }

      // 2. Telegram Webhook
      if (path === "/telegram/webhook" && method === "POST") {
        return await handleTelegramWebhook(request, db, env);
      }

      // 3. Dashboard API Routes (100% Cloudflare D1 + 60s Edge Cache for instant page switching)
      if (path.startsWith("/api/auth/")) {
        const authResp = await handleAuthRoutes(request, url, db, env);
        if (authResp) return authResp;
      }
      if (path === "/api/priority-516" && method === "GET") {
        const txt = env.ASSETS_KV ? await env.ASSETS_KV.get("_kh_priority_516.json", "text").catch(() => null) : null;
        if (txt) {
          return new Response(txt, {
            status: 200,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=3600" },
          });
        }
        return jsonResponse({ communes: [], sa_roles: {} });
      }
      if (path === "/api/route-plan" && method === "GET") {
        const todayYm = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7);
        const ym = url.searchParams.get("month") || todayYm;
        const planText = env.ASSETS_KV ? await env.ASSETS_KV.get(`_sa_route_plan_${ym}.json`, "text").catch(() => null) : null;
        if (planText) {
          return new Response(planText, {
            status: 200,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=600" },
          });
        }
        return jsonResponse({ month: ym, plans: {} });
      }
      if (path === "/api/mode" && method === "GET") {
        return jsonResponse({ preview: false, auth_required: false });
      }
      if (path === "/api/workspace" && method === "GET") {
        return await cachedApiJson(request, env, ctx, 300, () => handleWorkspace(db));
      }
      if (path.startsWith("/api/profile-photo/") && method === "GET") {
        const tid = path.slice("/api/profile-photo/".length);
        return await handleProfilePhoto(tid, env, ctx, request.url);
      }
      if (path === "/api/live-map" && method === "GET") {
        const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const toD = url.searchParams.get("to_date") || url.searchParams.get("day") || today;
        const ttl = toD < today ? 21600 : 300;
        return await cachedApiJson(request, env, ctx, ttl, () =>
          handleLiveMap(db, url.searchParams.get("day"), url.searchParams.get("from_date"), url.searchParams.get("to_date"), env)
        );
      }
      if (path === "/api/live-map/areas" && method === "GET") {
        if (env.ASSETS_KV) {
          const geo = await env.ASSETS_KV.get("_kh_boundaries.geojson", "text").catch(() => null);
          if (geo) {
            return new Response(geo, {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "public, max-age=86400",
                "X-Powered-By": "Cloudflare-Workers-KV",
              },
            });
          }
        }
        return jsonResponse({ type: "FeatureCollection", features: [] });
      }
      if (path === "/api/live-map/road-route" && method === "POST") {
        const body = await request.json().catch(() => ({}));
        return jsonResponse(await handleRoadRoute(body));
      }
      if (path === "/api/report-daily" && method === "GET") {
        const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const toD = url.searchParams.get("to_date") || today;
        return await cachedApiJson(request, env, ctx, toD < today ? 21600 : 300, () =>
          handleReportDaily(db, url.searchParams.get("from_date"), url.searchParams.get("to_date"))
        );
      }
      if (path === "/api/report-daily/export" && method === "GET") {
        return await cachedExportResponse(request, env, ctx, () =>
          handleReportDailyExport(db, url.searchParams.get("from_date"), url.searchParams.get("to_date"))
        );
      }
      if (path === "/api/report-daily/products" && method === "GET") {
        const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const toD = url.searchParams.get("to_date") || today;
        return await cachedApiJson(request, env, ctx, toD < today ? 21600 : 300, () =>
          handleReportDailyProducts(db, url.searchParams.get("from_date"), url.searchParams.get("to_date"))
        );
      }
      if (path === "/api/report-daily/products/export" && method === "GET") {
        return await cachedExportResponse(request, env, ctx, () =>
          handleReportDailyProductsExport(db, url.searchParams.get("from_date"), url.searchParams.get("to_date"))
        );
      }
      if (path === "/api/analytics" && method === "GET") {
        const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const toD = url.searchParams.get("to_date") || today;
        return await cachedApiJson(request, env, ctx, toD < today ? 21600 : 900, () =>
          handleAnalytics(
            db,
            url.searchParams.get("days") || 7,
            url.searchParams.get("from_date"),
            url.searchParams.get("to_date"),
            env
          )
        );
      }
      if (path === "/api/activity" && method === "GET") {
        return await cachedApiJson(request, env, ctx, 300, () =>
          handleActivity(
            db,
            url.searchParams.get("days") || 7,
            url.searchParams.get("kind") || "all",
            url.searchParams.get("page") || 1,
            url.searchParams.get("size") || 10,
            url.searchParams.get("from_date"),
            url.searchParams.get("to_date")
          )
        );
      }
      if (path === "/api/missing-report" && method === "GET") {
        const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
        const toD = url.searchParams.get("to_date") || today;
        return await cachedApiJson(request, env, ctx, toD < today ? 21600 : 600, () =>
          handleMissingReport(db, url.searchParams.get("from_date"), url.searchParams.get("to_date"))
        );
      }

      if (path.startsWith("/api/")) {
        if (method === "GET" && path.startsWith("/api/exports/")) {
          return await cachedExportResponse(request, env, ctx, () => handleCrudMutation(request, url, db, env));
        }
        const reqClone = method !== "GET" && method !== "HEAD" ? request.clone() : null;
        try {
          const crudResp = await handleCrudMutation(request, url, db, env);
          if (crudResp) {
            if (method !== "GET" && method !== "HEAD" && crudResp.ok) {
              MEM_API_CACHE.clear();
              if (env.ASSETS_KV) {
                const origin = url.origin;
                await Promise.all([
                  env.ASSETS_KV.delete(`_api:${origin}/api/workspace`).catch(() => {}),
                  env.ASSETS_KV.delete(`_api:${origin}/api/live-map`).catch(() => {}),
                  env.ASSETS_KV.delete(`_api:${origin}/api/missing-report`).catch(() => {}),
                ]);
              }
            }
            return crudResp;
          }
        } catch (crudErr) {
          if (reqClone && env.ASSETS_KV && /exceeded D1's free tier/i.test(String(crudErr?.message || crudErr))) {
            const rawBody = await reqClone.text().catch(() => "");
            const qKey = `_d1_q:crud:${Date.now()}:${Math.floor(Math.random() * 1e6).toString(36)}`;
            await env.ASSETS_KV.put(qKey, JSON.stringify({ method, path, search: url.search, body: rawBody }), { expirationTtl: 86400 * 7 });
            return jsonResponse({ ok: true, queued: true, message: "Saved to queue — will sync to D1 automatically when quota resets." }, 200);
          }
          throw crudErr;
        }
        return jsonResponse({ detail: `Endpoint not found: ${method} ${path}` }, 404);
      }

      // 4. Serve Vue 3 SPA Static Assets directly from Cloudflare KV
      if (method === "GET" || method === "HEAD") {
        const asset = await serveStaticAsset(path, env);
        if (asset) return asset;
        const indexHtml = await serveStaticAsset("/", env);
        if (indexHtml) return indexHtml;
      }

      return new Response("Not Found", { status: 404 });
    } catch (err) {
      ctx.waitUntil(sendHermesAlert(env.DB, env, path.startsWith("/telegram") ? "telegram" : "dashboard_api", err?.stack || err?.message || String(err)));
      if (path.startsWith("/telegram")) {
        return new Response("Temporary storage failure. Retry delivery.", { status: 503 });
      }
      return jsonResponse({ detail: String(err?.message || err) }, 500);
    }
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      handleCronScheduled(env.DB, env).catch((err) =>
        sendHermesAlert(env.DB, env, "cron_scheduler", err?.stack || err?.message || String(err))
      )
    );
  },
};
