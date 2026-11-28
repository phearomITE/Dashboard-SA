/**
 * Dashboard-SA — Cloudflare Worker Edge Proxy + Cloudflare D1 Sync + 24/7 Cron Keep-Alive
 *
 * - Proxies all dashboard & API traffic through Cloudflare's global edge
 * - Caches immutable static assets (/assets/*) at the edge for instant loads
 * - Binds Cloudflare D1 (dashboard-sa-db) for full 16-table cloud storage & /cf-d1-status
 * - Exposes authenticated /cf-d1-sync endpoint for fast batched sync into D1
 * - Runs a Cloudflare Cron Trigger every 5 minutes to ping /healthz so Render stays warm 24/7
 */

const DEFAULT_ORIGIN = "https://dashboard-sa-ordf.onrender.com";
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

export default {
  async fetch(request, env, ctx) {
    const originBase = (env.ORIGIN_URL || DEFAULT_ORIGIN).replace(/\/+$/, "");
    const incomingUrl = new URL(request.url);

    if (incomingUrl.pathname === "/cf-health") {
      return Response.json({
        ok: true,
        service: "dashboard-sa-edge",
        origin: originBase,
        d1_bound: Boolean(env.DB),
        colo: request.cf?.colo || "unknown",
        time: new Date().toISOString(),
      });
    }

    if (incomingUrl.pathname === "/cf-d1-status") {
      if (!env.DB) {
        return Response.json({ ok: false, error: "D1 binding DB not configured" }, { status: 500 });
      }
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
      return Response.json({
        ok: true,
        database: "dashboard-sa-db",
        total_tables: ALL_TABLES.length,
        total_rows: totalRows,
        tables: counts,
        checked_at: new Date().toISOString(),
      });
    }

    if (incomingUrl.pathname === "/cf-d1-sync" && request.method === "POST") {
      if (!env.DB) {
        return Response.json({ ok: false, error: "D1 binding DB not configured" }, { status: 500 });
      }
      const token = request.headers.get("X-Sync-Secret") || "";
      if (!env.SYNC_SECRET || token !== env.SYNC_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
      const body = await request.json();
      const statements = Array.isArray(body?.statements) ? body.statements : [];
      if (!statements.length) {
        return Response.json({ ok: true, executed: 0 });
      }
      const prepared = statements.map((item) => {
        if (typeof item === "string") {
          return env.DB.prepare(item);
        }
        const params = Array.isArray(item.params) ? item.params : [];
        return env.DB.prepare(item.sql).bind(...params);
      });
      await env.DB.batch(prepared);
      return Response.json({ ok: true, executed: prepared.length });
    }

    const targetUrl = new URL(incomingUrl.pathname + incomingUrl.search, originBase);
    const isStaticAsset =
      request.method === "GET" &&
      (incomingUrl.pathname.startsWith("/assets/") ||
        incomingUrl.pathname === "/favicon.ico" ||
        incomingUrl.pathname.endsWith(".png") ||
        incomingUrl.pathname.endsWith(".svg"));

    if (isStaticAsset) {
      const cache = caches.default;
      const cacheKey = new Request(incomingUrl.toString(), { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      const assetResp = await fetch(targetUrl.toString(), {
        method: "GET",
        headers: { "User-Agent": request.headers.get("User-Agent") || "Cloudflare-Worker" },
      });
      if (assetResp.ok) {
        const outHeaders = new Headers(assetResp.headers);
        outHeaders.set("Cache-Control", "public, max-age=86400, immutable");
        outHeaders.set("X-Edge-Proxy", "cloudflare-workers");
        const cacheable = new Response(assetResp.body, {
          status: assetResp.status,
          statusText: assetResp.statusText,
          headers: outHeaders,
        });
        ctx.waitUntil(cache.put(cacheKey, cacheable.clone()));
        return cacheable;
      }
      return assetResp;
    }

    const fwdHeaders = new Headers(request.headers);
    fwdHeaders.set("Host", new URL(originBase).host);
    fwdHeaders.set("X-Forwarded-Host", incomingUrl.host);
    fwdHeaders.set("X-Forwarded-Proto", "https");
    const clientIp = request.headers.get("CF-Connecting-IP");
    if (clientIp) {
      fwdHeaders.set("X-Real-IP", clientIp);
      fwdHeaders.set("X-Forwarded-For", clientIp);
    }

    const init = {
      method: request.method,
      headers: fwdHeaders,
      redirect: "manual",
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = request.body;
    }

    let originResp;
    try {
      originResp = await fetch(targetUrl.toString(), init);
    } catch (err) {
      return Response.json(
        { detail: "Origin backend is warming up. Please retry in a few seconds.", error: String(err) },
        { status: 502 }
      );
    }

    const respHeaders = new Headers(originResp.headers);
    respHeaders.set("X-Edge-Proxy", "cloudflare-workers");
    const location = respHeaders.get("Location");
    if (location && location.startsWith(originBase)) {
      respHeaders.set("Location", incomingUrl.origin + location.slice(originBase.length));
    }

    return new Response(originResp.body, {
      status: originResp.status,
      statusText: originResp.statusText,
      headers: respHeaders,
    });
  },

  async scheduled(_controller, env, ctx) {
    const originBase = (env.ORIGIN_URL || DEFAULT_ORIGIN).replace(/\/+$/, "");
    ctx.waitUntil(
      fetch(`${originBase}/healthz`, {
        method: "GET",
        headers: { "User-Agent": "Cloudflare-Cron-KeepAlive/1.0" },
      }).catch(() => {})
    );
  },
};
