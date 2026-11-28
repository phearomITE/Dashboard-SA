/**
 * Dashboard-SA — Cloudflare Worker Edge Proxy + 24/7 Cron Keep-Alive
 *
 * - Proxies all dashboard & API traffic through Cloudflare's global edge
 * - Caches immutable static assets (/assets/*) at the edge for instant loads
 * - Preserves auth cookies (fieldline_session), CSRF headers, and Excel/CSV downloads
 * - Runs a Cloudflare Cron Trigger every 5 minutes to ping /healthz so Render stays warm 24/7
 */

const DEFAULT_ORIGIN = "https://dashboard-sa-ordf.onrender.com";

export default {
  async fetch(request, env, ctx) {
    const originBase = (env.ORIGIN_URL || DEFAULT_ORIGIN).replace(/\/+$/, "");
    const incomingUrl = new URL(request.url);

    if (incomingUrl.pathname === "/cf-health") {
      return Response.json({
        ok: true,
        service: "dashboard-sa-edge",
        origin: originBase,
        colo: request.cf?.colo || "unknown",
        time: new Date().toISOString(),
      });
    }

    const targetUrl = new URL(incomingUrl.pathname + incomingUrl.search, originBase);
    const isStaticAsset =
      request.method === "GET" &&
      (incomingUrl.pathname.startsWith("/assets/") ||
        incomingUrl.pathname === "/favicon.ico" ||
        incomingUrl.pathname.endsWith(".png") ||
        incomingUrl.pathname.endsWith(".svg"));

    // Serve immutable hashed static assets from Cloudflare Edge Cache
    if (isStaticAsset) {
      const cache = caches.default;
      const cacheKey = new Request(incomingUrl.toString(), { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) {
        return cached;
      }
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

    // Forward dynamic HTML / API / POST / PUT / DELETE requests with full headers & cookies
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

    // Rewrite any Location redirect that points to the raw origin host back to the Worker host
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
