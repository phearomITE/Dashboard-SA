// dashboard/public/sa-enhancements.js
// Adds:
//  1. Email + 6-digit Verify Code Sign-In with Telegram Approve_View_Page approval & per-Controller access control
//  2. New "Plan SA" page (#plan-sa) showing monthly SA Route Plans (Villages + Converted Communes + CSV Export)
//  3. Controller Sub-Pages (#controller/<name>) showing Wrong Plan Alerts per Controller
//  4. Global Linked Filters (Region, Dealer, From Date, To Date) synced across ALL Dashboard pages

(function () {
  const AUTH_TOKEN_KEY = "sa_auth_token_v1";
  const AUTH_CACHE_KEY = "sa_auth_profile_v1";
  const FILTER_KEY = "sa_shared_filters_v1";

  function loadCachedAuth() {
    try {
      const tok = localStorage.getItem(AUTH_TOKEN_KEY);
      const raw = JSON.parse(localStorage.getItem(AUTH_CACHE_KEY) || "null");
      if (tok && raw && raw.authenticated && raw.status === "approved" && raw.email) {
        return { checked: true, ...raw };
      }
    } catch {}
    return { checked: false, authenticated: false, email: "", status: "signed_out", scope: "", label: "" };
  }

  const state = {
    auth: loadCachedAuth(),
    workspace: null,
    routePlan: null,
    controllersGrouped: [], // [{ name, regions: ['R1'], telegram_id }]
    applyingFilters: false,
    pollTimer: null,
  };

  function todayICT() {
    return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function getSharedFilters() {
    try {
      const raw = JSON.parse(localStorage.getItem(FILTER_KEY) || "{}");
      return {
        region: raw.region || "",
        dealer: raw.dealer || "",
        fromDate: raw.fromDate || "",
        toDate: raw.toDate || "",
      };
    } catch {
      return { region: "", dealer: "", fromDate: "", toDate: "" };
    }
  }

  function setSharedFilters(patch) {
    const cur = getSharedFilters();
    const next = { ...cur, ...patch };
    if ("region" in patch && patch.region !== cur.region) next.dealer = "";
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify(next));
    } catch {}
    return next;
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function apiJson(path, opts = {}) {
    const token = localStorage.getItem(AUTH_TOKEN_KEY) || "";
    const headers = { ...(opts.headers || {}) };
    if (token) headers["X-Auth-Token"] = token;
    if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    const r = await fetch(path, { ...opts, headers });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || data.detail || `HTTP ${r.status}`);
    return data;
  }

  // =========================================================================
  // 1. AUTH GATE (Email + 6-digit Verify Code + Telegram Approve_View_Page)
  // =========================================================================
  async function checkAuth() {
    const token = localStorage.getItem(AUTH_TOKEN_KEY) || "";
    if (!token) {
      localStorage.removeItem(AUTH_CACHE_KEY);
      state.auth = { checked: true, authenticated: false, status: "signed_out", email: "", scope: "" };
      renderAuthOverlay();
      return;
    }
    try {
      const data = await apiJson("/api/auth/me");
      state.auth = { checked: true, ...data };
      if (data.authenticated && data.status === "approved") {
        localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(data));
      } else if (!data.authenticated || data.status === "denied") {
        localStorage.removeItem(AUTH_CACHE_KEY);
        if (!data.authenticated) localStorage.removeItem(AUTH_TOKEN_KEY);
      }
    } catch {
      // Keep cached approved session on transient network/500 errors so refresh never logs you out
      if (!state.auth.authenticated || state.auth.status !== "approved") {
        state.auth = { checked: true, authenticated: false, status: "signed_out", email: "", scope: "" };
      }
    }
    renderAuthOverlay();
    renderSidebarItems();
    renderCustomPage();
    if (state.auth.authenticated && state.auth.status === "pending") {
      clearTimeout(state.pollTimer);
      state.pollTimer = setTimeout(checkAuth, 4000);
    }
  }

  function renderAuthOverlay() {
    let el = document.getElementById("sa-auth-gate");
    if (state.auth.authenticated && state.auth.status === "approved") {
      if (el) el.remove();
      renderSidebarAccountBadge();
      return;
    }
    if (!el) {
      el = document.createElement("div");
      el.id = "sa-auth-gate";
      el.style.cssText =
        "position:fixed;inset:0;z-index:9999;background:linear-gradient(135deg,#064e3b 0%,#0f766e 55%,#ecfdf5 100%);display:flex;align-items:center;justify-content:center;padding:20px;font-family:system-ui,-apple-system,sans-serif;";
      document.body.appendChild(el);
    }

    if (state.auth.authenticated && state.auth.status === "pending") {
      el.innerHTML = `
        <div style="background:#fff;border-radius:16px;padding:28px 30px;width:min(440px,95vw);box-shadow:0 24px 60px rgba(0,0,0,.22);text-align:center">
          <div style="font-size:38px;margin-bottom:8px">⏳</div>
          <h2 style="margin:0 0 8px;font-size:20px;color:#0f172a">Waiting for Admin Approval</h2>
          <p style="margin:0 0 14px;color:#475569;font-size:14px">Signed in as <b>${esc(state.auth.email)}</b></p>
          <p style="margin:0 0 20px;color:#64748b;font-size:13px;background:#f8fafc;padding:12px;border-radius:10px;border:1px solid #e2e8f0">
            Please ask Admin to tap <b>Allow</b> in Telegram:<br><code>SA_Controll → Approve_View_Page</code>.<br>This page unlocks automatically once approved.
          </p>
          <div style="display:flex;gap:8px;justify-content:center">
            <button id="sa-auth-refresh" style="background:#0f766e;color:#fff;border:none;border-radius:9px;padding:9px 16px;font-weight:600;cursor:pointer">Check status</button>
            <button id="sa-auth-signout" style="background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;border-radius:9px;padding:9px 16px;font-weight:600;cursor:pointer">Use another email</button>
          </div>
        </div>`;
      el.querySelector("#sa-auth-refresh").onclick = () => checkAuth();
      el.querySelector("#sa-auth-signout").onclick = () => doLogout();
      return;
    }

    if (state.auth.authenticated && state.auth.status === "denied") {
      el.innerHTML = `
        <div style="background:#fff;border-radius:16px;padding:28px 30px;width:min(440px,95vw);box-shadow:0 24px 60px rgba(0,0,0,.22);text-align:center">
          <div style="font-size:38px;margin-bottom:8px">🚫</div>
          <h2 style="margin:0 0 8px;font-size:20px;color:#991b1b">Access Denied / Revoked</h2>
          <p style="margin:0 0 18px;color:#475569;font-size:14px">Your email <b>${esc(state.auth.email)}</b> does not currently have dashboard access.</p>
          <button id="sa-auth-signout" style="background:#0f766e;color:#fff;border:none;border-radius:9px;padding:10px 18px;font-weight:600;cursor:pointer">Sign in with another email</button>
        </div>`;
      el.querySelector("#sa-auth-signout").onclick = () => doLogout();
      return;
    }

    // Simple 1-step Email Sign-In Form (no verification code; approval handled in Telegram Approve_View_Page)
    if (el.dataset.rendered === "form") return;
    el.dataset.rendered = "form";
    el.innerHTML = `
      <div style="background:#fff;border-radius:16px;padding:28px 30px;width:min(430px,95vw);box-shadow:0 24px 60px rgba(0,0,0,.22)">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px">
          <div style="width:40px;height:40px;border-radius:10px;background:#0f766e;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:17px">SA</div>
          <div>
            <h2 style="margin:0;font-size:19px;color:#0f172a">Dashboard-SA Sign In</h2>
            <div style="font-size:12px;color:#64748b">Chip Mong FoodBev · Telegram Admin Approval</div>
          </div>
        </div>
        <form id="sa-login-form">
          <label style="display:block;font-size:13px;font-weight:600;color:#334155;margin-bottom:5px">Email address</label>
          <input id="sa-login-email" type="email" required placeholder="name@example.com" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:9px;font-size:14px;margin-bottom:12px" />
          <button id="sa-signin-btn" type="submit" style="width:100%;background:#0f766e;color:#fff;border:none;border-radius:9px;padding:10px 14px;font-size:14px;font-weight:600;cursor:pointer">Sign In</button>
        </form>
        <div id="sa-auth-msg" style="margin-top:12px;font-size:13px;color:#475569;min-height:18px"></div>
      </div>`;

    const formEl = el.querySelector("#sa-login-form");
    const emailInput = el.querySelector("#sa-login-email");
    const msgEl = el.querySelector("#sa-auth-msg");
    const signBtn = el.querySelector("#sa-signin-btn");

    formEl.onsubmit = async (ev) => {
      ev.preventDefault();
      const email = emailInput.value.trim();
      if (!email) { msgEl.style.color = "#dc2626"; msgEl.textContent = "Please enter your email address."; return; }
      signBtn.disabled = true; signBtn.textContent = "Signing in…";
      msgEl.textContent = "";
      try {
        const res = await apiJson("/api/auth/signin", { method: "POST", body: JSON.stringify({ email }) });
        localStorage.setItem(AUTH_TOKEN_KEY, res.token);
        el.dataset.rendered = "";
        await checkAuth();
      } catch (err) {
        msgEl.style.color = "#dc2626";
        msgEl.textContent = err.message;
      } finally {
        signBtn.disabled = false; signBtn.textContent = "Sign In";
      }
    };
  }

  async function doLogout() {
    try { await apiJson("/api/auth/logout", { method: "POST" }); } catch {}
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_CACHE_KEY);
    state.auth = { checked: true, authenticated: false, status: "signed_out", email: "", scope: "" };
    const el = document.getElementById("sa-auth-gate");
    if (el) el.dataset.rendered = "";
    await checkAuth();
  }

  function renderSidebarAccountBadge() {
    const aside = document.querySelector("aside, .sidebar, nav");
    if (!aside) return;
    let badge = document.getElementById("sa-user-badge");
    if (!badge) {
      badge = document.createElement("div");
      badge.id = "sa-user-badge";
      badge.style.cssText = "margin:8px 12px 12px;padding:8px 10px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;font-size:11px;color:#334155;";
      aside.appendChild(badge);
    }
    badge.innerHTML = `
      <div style="font-weight:700;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(state.auth.email)}">${esc(state.auth.email)}</div>
      <div style="color:#047857;margin:2px 0 6px">${esc(state.auth.scope === "ALL" ? "Admin (All Pages)" : "Controller: " + state.auth.scope)}</div>
      <button id="sa-logout-btn" type="button" style="width:100%;padding:4px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;font-size:11px;font-weight:600;color:#475569">Sign out</button>`;
    badge.querySelector("#sa-logout-btn").onclick = () => doLogout();
  }

  // =========================================================================
  // 2. SIDEBAR: Add "Plan SA" + Controller Sub-Pages (filtered by Auth Scope)
  // =========================================================================
  async function loadWorkspace() {
    if (state.workspace) return state.workspace;
    try {
      state.workspace = await apiJson("/api/workspace");
      const byName = new Map();
      for (const c of state.workspace.controllers || []) {
        if (!c.regional) continue;
        const nm = String(c.name || "").trim();
        if (!nm) continue;
        if (!byName.has(nm)) byName.set(nm, { name: nm, regions: [], telegram_id: c.telegram_id });
        const item = byName.get(nm);
        if (c.scope && !item.regions.includes(c.scope)) item.regions.push(c.scope);
      }
      state.controllersGrouped = [...byName.values()];
    } catch {}
    renderSidebarItems();
    return state.workspace;
  }

  function allowedControllers() {
    if (!state.auth.authenticated || state.auth.status !== "approved") return [];
    if (state.auth.scope === "ALL") return state.controllersGrouped;
    return state.controllersGrouped.filter(
      (c) => c.name.toLowerCase() === String(state.auth.scope || "").toLowerCase()
    );
  }

  function renderSidebarItems() {
    // 0. Add "Performance Commune" sub-link right under Overview link
    const ovLink = document.querySelector('a[href="#overview"], a[href*="#overview"]');
    if (ovLink && !document.getElementById("sa-ov-subnav")) {
      const ovWrap = document.createElement("div");
      ovWrap.id = "sa-ov-subnav";
      ovWrap.style.cssText = "display:flex;flex-direction:column;gap:2px;margin:2px 0 6px 18px;padding-left:10px;border-left:2px solid #e2e8f0;";
      ovWrap.innerHTML = `<a id="sa-nav-perf-commune" href="#performance-commune" style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;border-radius:7px;font-size:12px;text-decoration:none;color:#475569;font-weight:500"><span>Performance Commune</span><span style="font-size:10px;color:#047857;font-weight:700">516</span></a>`;
      ovLink.parentNode.insertBefore(ovWrap, ovLink.nextSibling);
    }

    // 1. Add "Plan SA" link right after Annual Leave link
    const alLink = document.querySelector('a[href="#annual-leave"], a[href*="#annual-leave"]');
    if (alLink && !document.getElementById("sa-nav-plan-sa")) {
      const planA = document.createElement("a");
      planA.id = "sa-nav-plan-sa";
      planA.href = "#plan-sa";
      planA.className = alLink.className.replace(/\bactive\b/g, "").trim();
      planA.innerHTML = `<span style="display:inline-flex;align-items:center;justify-content:center;width:18px;font-size:14px">📅</span><span>Plan SA</span>`;
      alLink.parentNode.insertBefore(planA, alLink.nextSibling);
    }

    // 2. Add Controller Sub-Pages right under Controllers link
    const ctrlLink = document.querySelector('a[href="#controllers"], a[href*="#controllers"]');
    if (ctrlLink) {
      let wrap = document.getElementById("sa-ctrl-subnav");
      if (!wrap) {
        wrap = document.createElement("div");
        wrap.id = "sa-ctrl-subnav";
        wrap.style.cssText = "display:flex;flex-direction:column;gap:2px;margin:2px 0 6px 18px;padding-left:10px;border-left:2px solid #e2e8f0;";
        ctrlLink.parentNode.insertBefore(wrap, ctrlLink.nextSibling);
      }
      const list = allowedControllers();
      wrap.innerHTML = list
        .map((c) => {
          const href = `#controller/${encodeURIComponent(c.name)}`;
          const active = location.hash === href;
          return `<a href="${href}" style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;border-radius:7px;font-size:12px;text-decoration:none;color:${active ? "#065f46" : "#475569"};background:${active ? "#ecfdf5" : "transparent"};font-weight:${active ? "700" : "500"}">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.name)}</span>
            <span style="font-size:10px;color:#64748b;margin-left:4px">${esc(c.regions.join(","))}</span>
          </a>`;
        })
        .join("");
    }

    // Highlight Plan SA & Performance Commune active state
    const planNav = document.getElementById("sa-nav-plan-sa");
    if (planNav) {
      planNav.style.background = location.hash === "#plan-sa" ? "#ecfdf5" : "";
      planNav.style.color = location.hash === "#plan-sa" ? "#065f46" : "";
      planNav.style.fontWeight = location.hash === "#plan-sa" ? "700" : "";
    }
    const pcNav = document.getElementById("sa-nav-perf-commune");
    if (pcNav) {
      pcNav.style.background = location.hash === "#performance-commune" ? "#ecfdf5" : "";
      pcNav.style.color = location.hash === "#performance-commune" ? "#065f46" : "#475569";
      pcNav.style.fontWeight = location.hash === "#performance-commune" ? "700" : "500";
    }
  }

  // =========================================================================
  // 3. CUSTOM PAGES: #plan-sa AND #controller/<name>
  // =========================================================================
  function getMainHost() {
    return document.querySelector("main") || document.querySelector(".main-content") || document.querySelector("#app");
  }

  function hideCustomPage() {
    const host = getMainHost();
    const existing = document.getElementById("sa-custom-page");
    if (existing) existing.remove();
    if (host) {
      for (const ch of host.children) {
        if (ch.dataset && ch.dataset.saHidden === "1") {
          ch.style.display = "";
          delete ch.dataset.saHidden;
        }
      }
    }
  }

  function mountCustomPage() {
    const host = getMainHost();
    if (!host) return null;
    for (const ch of host.children) {
      if (ch.id !== "sa-custom-page" && ch.tagName !== "HEADER" && !ch.classList.contains("topbar")) {
        if (ch.style.display !== "none") {
          ch.dataset.saHidden = "1";
          ch.style.display = "none";
        }
      }
    }
    let page = document.getElementById("sa-custom-page");
    if (!page) {
      page = document.createElement("section");
      page.id = "sa-custom-page";
      page.style.cssText = "padding:18px 22px;max-width:1600px;width:100%;box-sizing:border-box;";
      host.appendChild(page);
    }
    return page;
  }

  async function renderPlanSaPage() {
    const page = mountCustomPage();
    if (!page) return;
    page.innerHTML = `<div style="padding:30px;color:#64748b">Loading SA Route Plan…</div>`;

    const today = todayICT();
    const ym = today.slice(0, 7);
    if (!state.routePlan || state.routePlan.month !== ym) {
      try {
        state.routePlan = await apiJson(`/api/route-plan?month=${ym}`);
      } catch {
        state.routePlan = { month: ym, plans: {} };
      }
    }

    const sf = getSharedFilters();
    let selDay = String(Number(today.slice(8, 10)));
    let selReg = sf.region || "";
    let selDealer = sf.dealer || "";
    let q = "";

    const allEntries = Object.entries(state.routePlan.plans || {}).map(([empId, p]) => ({
      empId,
      name: p.n || empId,
      region: p.r || "",
      dealer: p.dlr || "",
      days: p.days || {},
    }));
    const regions = [...new Set(allEntries.map((x) => x.region).filter(Boolean))].sort();

    function draw() {
      const dealers = [...new Set(allEntries.filter((x) => !selReg || x.region === selReg).map((x) => x.dealer).filter(Boolean))].sort();
      const term = q.trim().toLowerCase();
      const rows = allEntries
        .filter((x) => (!selReg || x.region === selReg) && (!selDealer || x.dealer === selDealer))
        .map((x) => {
          const dp = x.days[selDay] || null;
          return {
            ...x,
            off: Boolean(!dp || dp.off),
            raw: dp?.raw || (dp?.off ? "Day Off" : "—"),
            communes: Array.isArray(dp?.c) ? dp.c.join(", ") : "",
          };
        })
        .filter((r) => !term || [r.empId, r.name, r.region, r.dealer, r.raw, r.communes].some((v) => String(v || "").toLowerCase().includes(term)));

      const activeCnt = rows.filter((r) => !r.off).length;
      const offCnt = rows.filter((r) => r.off).length;
      const mappedCnt = rows.filter((r) => r.communes).length;

      page.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px">
          <div>
            <h1 style="margin:0;font-size:22px;color:#0f172a">Plan SA · ${esc(state.routePlan.month || ym)}</h1>
            <div style="font-size:12px;color:#64748b">Daily SA Route Plan · Khmer Villages (ភូមិ) & Converted Official Communes</div>
          </div>
          <button id="sa-plan-export" type="button" style="background:#0f766e;color:#fff;border:none;border-radius:9px;padding:8px 14px;font-size:13px;font-weight:600;cursor:pointer">⬇ Export CSV</button>
        </div>

        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px;display:flex;flex-wrap:wrap;gap:10px;align-items:end;margin-bottom:12px">
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#475569">Day (${esc(ym)})
            <select id="sa-p-day" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px">
              ${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${String(i + 1) === selDay ? "selected" : ""}>${esc(ym)}-${String(i + 1).padStart(2, "0")}</option>`).join("")}
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#475569">Region
            <select id="sa-p-reg" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px">
              <option value="">All regions</option>
              ${regions.map((r) => `<option value="${esc(r)}" ${r === selReg ? "selected" : ""}>${esc(r)}</option>`).join("")}
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#475569">Dealer
            <select id="sa-p-dlr" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px">
              <option value="">All dealers</option>
              ${dealers.map((d) => `<option value="${esc(d)}" ${d === selDealer ? "selected" : ""}>${esc(d)}</option>`).join("")}
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#475569;flex:1;min-width:200px">Search SA / Village / Commune
            <input id="sa-p-q" type="search" value="${esc(q)}" placeholder="Employee ID, Name, ភូមិ, Commune…" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px" />
          </label>
        </div>

        <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px">
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px"><div style="font-size:11px;color:#64748b">Total SA in Plan</div><div style="font-size:20px;font-weight:700">${rows.length}</div></div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px"><div style="font-size:11px;color:#64748b">Working Today</div><div style="font-size:20px;font-weight:700;color:#047857">${activeCnt}</div></div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px"><div style="font-size:11px;color:#64748b">Day Off / Blank</div><div style="font-size:20px;font-weight:700;color:#64748b">${offCnt}</div></div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px"><div style="font-size:11px;color:#64748b">Mapped to Official Communes</div><div style="font-size:20px;font-weight:700;color:#0f766e">${mappedCnt}</div></div>
        </div>

        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:auto">
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead>
              <tr style="background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left">
                <th style="padding:10px 12px">Emp ID</th>
                <th style="padding:10px 12px">SA Name</th>
                <th style="padding:10px 12px">Region</th>
                <th style="padding:10px 12px">Dealer</th>
                <th style="padding:10px 12px">Planned Route & Villages (ភូមិ)</th>
                <th style="padding:10px 12px">Converted Commune(s)</th>
                <th style="padding:10px 12px">Status</th>
              </tr>
            </thead>
            <tbody>
              ${rows.length ? rows.map((r) => `
                <tr style="border-bottom:1px solid #f1f5f9">
                  <td style="padding:9px 12px;font-family:monospace">${esc(r.empId)}</td>
                  <td style="padding:9px 12px;font-weight:600">${esc(r.name)}</td>
                  <td style="padding:9px 12px">${esc(r.region)}</td>
                  <td style="padding:9px 12px">${esc(r.dealer)}</td>
                  <td style="padding:9px 12px;max-width:380px;white-space:normal;word-break:break-word;overflow-wrap:anywhere;line-height:1.45">${esc(r.raw)}</td>
                  <td style="padding:9px 12px;max-width:240px;white-space:normal;word-break:break-word;overflow-wrap:anywhere;line-height:1.45;color:#0f766e;font-weight:500">${esc(r.communes || (r.off ? "—" : "Dealer Area"))}</td>
                  <td style="padding:9px 12px"><span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:${r.off ? "#f1f5f9" : "#dcfce7"};color:${r.off ? "#64748b" : "#166534"}">${r.off ? "Day Off" : "Planned"}</span></td>
                </tr>`).join("") : `<tr><td colspan="7" style="padding:24px;text-align:center;color:#64748b">No SA plans match your filters.</td></tr>`}
            </tbody>
          </table>
        </div>`;

      page.querySelector("#sa-p-day").onchange = (e) => { selDay = e.target.value; draw(); };
      page.querySelector("#sa-p-reg").onchange = (e) => { selReg = e.target.value; selDealer = ""; setSharedFilters({ region: selReg, dealer: "" }); draw(); };
      page.querySelector("#sa-p-dlr").onchange = (e) => { selDealer = e.target.value; setSharedFilters({ dealer: selDealer }); draw(); };
      page.querySelector("#sa-p-q").oninput = (e) => { q = e.target.value; draw(); };
      page.querySelector("#sa-plan-export").onclick = () => {
        const hdr = ["Emp ID", "SA Name", "Region", "Dealer", "Date", "Planned Villages", "Converted Communes", "Status"];
        const dtStr = `${ym}-${String(selDay).padStart(2, "0")}`;
        const lines = [hdr, ...rows.map((r) => [r.empId, r.name, r.region, r.dealer, dtStr, r.raw, r.communes || "Dealer Area", r.off ? "Day Off" : "Planned"])];
        const csv = "\uFEFF" + lines.map((ln) => ln.map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(",")).join("\r\n");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        a.download = `plan-sa-${dtStr}.csv`;
        a.click();
      };
    }
    draw();
  }

  async function renderControllerSubPage(ctrlName) {
    const page = mountCustomPage();
    if (!page) return;
    const allowed = allowedControllers();
    const ctrl = allowed.find((c) => c.name.toLowerCase() === ctrlName.toLowerCase());
    if (!ctrl) {
      page.innerHTML = `<div style="background:#fff;border:1px solid #fecaca;border-radius:12px;padding:28px;text-align:center;color:#991b1b"><b>Access Restricted</b><p style="color:#64748b">Your account does not have permission to view <b>${esc(ctrlName)}</b>'s sub-page.</p></div>`;
      return;
    }

    const sf = getSharedFilters();
    let day = sf.fromDate || todayICT();
    let q = "";
    let activeTab = "wrong"; // "sas" | "all" | "on" | "wrong" | "noplan"
    page.innerHTML = `<div style="padding:30px;color:#64748b">Loading ${esc(ctrl.name)} Wrong Plan Alerts…</div>`;

    async function loadAndDraw() {
      let lm;
      try {
        lm = await apiJson(`/api/live-map?from_date=${day}&to_date=${day}`);
      } catch {
        lm = { events: [] };
      }
      const regSet = new Set(ctrl.regions.map((r) => r.toUpperCase()));
      const events = (lm.events || []).filter((e) => regSet.has(String(e.region || "").toUpperCase()));
      const wrongEvents = events.filter((e) => e.wrong_plan);
      const onPlanEvents = events.filter((e) => e.planned_route && !e.wrong_plan);
      const noPlanEvents = events.filter((e) => !e.planned_route && !e.wrong_plan);
      const checkedMap = new Map();
      for (const e of events) {
        const k = String(e.employee_id || "");
        if (!checkedMap.has(k)) checkedMap.set(k, { count: 0, first: e.at, last: e.at, dealer: e.dealer, region: e.region });
        const st = checkedMap.get(k);
        st.count++;
        if (e.at < st.first) st.first = e.at;
        if (e.at > st.last) st.last = e.at;
      }
      const ctrlRoster = (state.workspace?.roster || []).filter((r) => regSet.has(String(r.region || "").toUpperCase()));
      const checkedSas = checkedMap.size;
      const totalSas = ctrlRoster.length;

      function drawTable() {
        const term = q.trim().toLowerCase();
        const cardStyle = (tab, accent = "#0f766e", bg = "#fff", border = "#e2e8f0") =>
          `text-align:left;cursor:pointer;background:${activeTab === tab ? (tab === "wrong" ? "#fef2f2" : "#f0fdf4") : bg};border:${activeTab === tab ? "2px solid " + accent : "1px solid " + border};border-radius:10px;padding:10px 14px;transition:all .15s`;

        const activeEvents =
          activeTab === "all"
            ? events
            : activeTab === "on"
            ? onPlanEvents
            : activeTab === "noplan"
            ? noPlanEvents
            : wrongEvents;

        const filteredEvents = activeEvents.filter(
          (e) => !term || [e.name, e.dealer, e.commune, e.district, e.planned_route, (e.planned_communes || []).join(" ")].some((v) => String(v || "").toLowerCase().includes(term))
        );

        const filteredSas = ctrlRoster.filter(
          (r) => !term || [r.name, r.dealer, r.region, r.employee_id, r.telegram_id].some((v) => String(v || "").toLowerCase().includes(term))
        );

        const tabTitle =
          activeTab === "sas"
            ? `👥 SAs in ${ctrl.regions.join(", ")} (${filteredSas.length})`
            : activeTab === "all"
            ? `📍 All Check-Ins (${filteredEvents.length})`
            : activeTab === "on"
            ? `✅ On Plan Check-Ins (${filteredEvents.length})`
            : activeTab === "noplan"
            ? `⚪ No Plan Check-Ins (${filteredEvents.length})`
            : `🚨 Wrong Plan Check-In Alerts (${filteredEvents.length})`;

        const wrapCell = "padding:9px 12px;max-width:320px;white-space:normal;word-break:break-word;overflow-wrap:anywhere;line-height:1.45";

        const tableHtml =
          activeTab === "sas"
            ? `<table style="width:100%;border-collapse:collapse;font-size:13px">
                <thead>
                  <tr style="background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left">
                    <th style="padding:10px 12px">SA Name</th>
                    <th style="padding:10px 12px">Emp ID</th>
                    <th style="padding:10px 12px">Region / Dealer</th>
                    <th style="padding:10px 12px">Status</th>
                    <th style="padding:10px 12px">Visits</th>
                    <th style="padding:10px 12px">First / Latest</th>
                    <th style="padding:10px 12px">Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredSas.map((r) => {
                    const st = checkedMap.get(String(r.telegram_id || ""));
                    return `<tr style="border-bottom:1px solid #f1f5f9">
                      <td style="padding:9px 12px;font-weight:600">${esc(r.name)}</td>
                      <td style="padding:9px 12px;font-family:monospace">${esc(r.employee_id || "—")}</td>
                      <td style="padding:9px 12px">${esc(r.region)} / ${esc(r.dealer)}</td>
                      <td style="padding:9px 12px"><span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:${st ? "#dcfce7" : "#fee2e2"};color:${st ? "#166534" : "#991b1b"}">${st ? "Checked In" : "Not Checked In"}</span></td>
                      <td style="padding:9px 12px;font-weight:700">${st ? st.count : 0}</td>
                      <td style="padding:9px 12px">${st ? `${esc(String(st.first).slice(11, 16))} – ${esc(String(st.last).slice(11, 16))}` : "—"}</td>
                      <td style="padding:9px 12px"><button class="sa-goto-map" data-reg="${esc(r.region)}" data-dlr="${esc(r.dealer)}" style="background:#0f766e;color:#fff;border:none;border-radius:6px;padding:4px 9px;font-size:12px;cursor:pointer">Live Map ↗</button></td>
                    </tr>`;
                  }).join("")}
                </tbody>
              </table>`
            : `<table style="width:100%;border-collapse:collapse;font-size:13px;table-layout:auto">
                <thead>
                  <tr style="background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left">
                    <th style="padding:10px 12px">SA Name</th>
                    <th style="padding:10px 12px">Region / Dealer</th>
                    <th style="padding:10px 12px">Time</th>
                    <th style="padding:10px 12px">Actual GPS Village & Commune</th>
                    <th style="padding:10px 12px">Planned Villages (ភូមិ)</th>
                    <th style="padding:10px 12px">Converted Commune(s)</th>
                    <th style="padding:10px 12px">Plan Status</th>
                    <th style="padding:10px 12px">Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredEvents.length ? filteredEvents.map((e) => {
                    const badge = e.wrong_plan
                      ? `<span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:#fee2e2;color:#991b1b">Wrong Plan</span>`
                      : e.planned_route
                      ? `<span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:#dcfce7;color:#166534">On Plan</span>`
                      : `<span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:#f1f5f9;color:#475569">No Plan</span>`;
                    return `<tr style="border-bottom:1px solid #f1f5f9">
                      <td style="${wrapCell};max-width:190px;font-weight:600">${esc(e.name)}</td>
                      <td style="padding:9px 12px;white-space:nowrap">${esc(e.region)} / ${esc(e.dealer)}</td>
                      <td style="padding:9px 12px;white-space:nowrap">${esc(String(e.at || "").slice(11, 16))}</td>
                      <td style="${wrapCell};max-width:210px;color:${e.wrong_plan ? "#dc2626" : "#0f172a"};font-weight:600">${esc([e.village, e.commune, e.district].filter(Boolean).join(" · ") || "—")}</td>
                      <td style="${wrapCell}">${esc((e.planned_route || "—").slice(0, 110))}</td>
                      <td style="${wrapCell};max-width:210px;color:#0f766e">${esc((e.planned_communes || []).join(", ") || (e.planned_route ? "Dealer Area" : "—"))}</td>
                      <td style="padding:9px 12px;white-space:nowrap">${badge}</td>
                      <td style="padding:9px 12px;white-space:nowrap"><button class="sa-goto-map" data-reg="${esc(e.region)}" data-dlr="${esc(e.dealer)}" style="background:#0f766e;color:#fff;border:none;border-radius:6px;padding:4px 9px;font-size:12px;cursor:pointer">Live Map ↗</button></td>
                    </tr>`;
                  }).join("") : `<tr><td colspan="8" style="padding:24px;text-align:center;color:#047857">No records found for this filter.</td></tr>`}
                </tbody>
              </table>`;

        page.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px">
            <div>
              <h1 style="margin:0;font-size:22px;color:#0f172a">Controller · ${esc(ctrl.name)} (${esc(ctrl.regions.join(", "))})</h1>
              <div style="font-size:12px;color:#64748b">Click any KPI card below to filter · Total (${events.length}) = On Plan (${onPlanEvents.length}) + Wrong Plan (${wrongEvents.length}) + No Plan (${noPlanEvents.length})</div>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <input id="sa-c-day" type="date" value="${esc(day)}" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px" />
              <input id="sa-c-q" type="search" value="${esc(q)}" placeholder="Search SA, Dealer, Commune…" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px;min-width:210px" />
            </div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-bottom:14px">
            <button type="button" class="sa-c-tab" data-tab="sas" style="${cardStyle("sas")}"><div style="font-size:11px;color:#64748b">Total SA / Checked In ↗</div><div style="font-size:20px;font-weight:700">${totalSas} <span style="font-size:14px;color:#047857">/ ${checkedSas}</span></div></button>
            <button type="button" class="sa-c-tab" data-tab="all" style="${cardStyle("all")}"><div style="font-size:11px;color:#64748b">Total Check-Ins ↗</div><div style="font-size:20px;font-weight:700">${events.length}</div></button>
            <button type="button" class="sa-c-tab" data-tab="on" style="${cardStyle("on", "#047857")}"><div style="font-size:11px;color:#64748b">On Plan Check-Ins ↗</div><div style="font-size:20px;font-weight:700;color:#047857">${onPlanEvents.length}</div></button>
            <button type="button" class="sa-c-tab" data-tab="wrong" style="${cardStyle("wrong", "#dc2626", "#fef2f2", "#fecaca")}"><div style="font-size:11px;color:#991b1b;font-weight:600">🚨 Wrong Plan Alerts ↗</div><div style="font-size:20px;font-weight:800;color:#dc2626">${wrongEvents.length}</div></button>
            <button type="button" class="sa-c-tab" data-tab="noplan" style="${cardStyle("noplan", "#475569")}"><div style="font-size:11px;color:#64748b">No Plan Check-Ins ↗</div><div style="font-size:20px;font-weight:700;color:#475569">${noPlanEvents.length}</div></button>
          </div>

          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:auto">
            <div style="padding:12px 14px;border-bottom:1px solid #e2e8f0;font-weight:700;color:${activeTab === "wrong" ? "#991b1b" : "#0f172a"}">${esc(tabTitle)}</div>
            ${tableHtml}
          </div>`;

        page.querySelectorAll(".sa-c-tab").forEach((btn) => {
          btn.onclick = () => { activeTab = btn.dataset.tab; drawTable(); };
        });
        page.querySelector("#sa-c-day").onchange = (ev) => { day = ev.target.value; setSharedFilters({ fromDate: day, toDate: day }); loadAndDraw(); };
        page.querySelector("#sa-c-q").oninput = (ev) => { q = ev.target.value; drawTable(); };
        page.querySelectorAll(".sa-goto-map").forEach((btn) => {
          btn.onclick = () => {
            setSharedFilters({ region: btn.dataset.reg, dealer: btn.dataset.dlr, fromDate: day, toDate: day });
            location.hash = "#live-map";
          };
        });
      }
      drawTable();
    }
    loadAndDraw();
  }

  async function renderPerformanceCommunePage() {
    const page = mountCustomPage();
    if (!page) return;
    const today = todayICT();
    const shared = getSharedFilters();
    const monthStart = `${today.slice(0, 8)}01`;
    let fromDate = shared.fromDate || monthStart;
    let toDate = shared.toDate || today;
    if (fromDate > toDate) fromDate = toDate;
    let regionFilter = shared.region || "";
    let dealerFilter = shared.dealer || "";
    let searchQ = "";
    let activeTab = "matrix";

    page.innerHTML = `<div style="padding:40px;text-align:center;color:#64748b">Loading Performance Commune (516 Priority Communes · SA Critical Location)…</div>`;

    let p516 = { communes: [], sa_roles: {} };
    try { p516 = await apiJson("/api/priority-516"); } catch {}

    const criticalSAs = Object.entries(p516.sa_roles || {})
      .filter(([, r]) => r && (r.crit || r.is_critical))
      .map(([empId, r]) => ({
        emp_id: String(empId),
        name: r.name || empId,
        region: r.region || "",
        dealer: r.dealer || "",
        position: r.role || "SA Critical Location",
      }))
      .sort((a, b) => a.region.localeCompare(b.region) || a.dealer.localeCompare(b.dealer) || a.name.localeCompare(b.name));

    const dayCache = new Map();
    function listDays(d1, d2) {
      const out = [];
      let cur = new Date(`${d1}T00:00:00Z`);
      const end = new Date(`${d2}T00:00:00Z`);
      let guard = 0;
      while (cur <= end && guard < 31) {
        out.push(cur.toISOString().slice(0, 10));
        cur = new Date(cur.getTime() + 86400000);
        guard++;
      }
      return out;
    }

    async function fetchRangeEvents() {
      const days = listDays(fromDate, toDate);
      const missing = days.filter((d) => !dayCache.has(d));
      for (let i = 0; i < missing.length; i += 6) {
        const batch = missing.slice(i, i + 6);
        await Promise.all(
          batch.map(async (d) => {
            try {
              const res = await apiJson(`/api/live-map?from_date=${encodeURIComponent(d)}&to_date=${encodeURIComponent(d)}`);
              dayCache.set(d, res.events || []);
            } catch {
              dayCache.set(d, []);
            }
          })
        );
      }
      return { days, eventsByDay: Object.fromEntries(days.map((d) => [d, dayCache.get(d) || []])) };
    }

    async function loadAndDraw() {
      const { days, eventsByDay } = await fetchRangeEvents();

      function draw() {
        const regions = [...new Set(criticalSAs.map((s) => s.region).filter(Boolean))].sort();
        const dealers = [...new Set(criticalSAs.filter((s) => !regionFilter || s.region === regionFilter).map((s) => s.dealer).filter(Boolean))].sort();
        const ql = searchQ.trim().toLowerCase();

        const filteredSAs = criticalSAs.filter((s) => {
          if (regionFilter && s.region !== regionFilter) return false;
          if (dealerFilter && s.dealer !== dealerFilter) return false;
          if (ql && !`${s.emp_id} ${s.name} ${s.dealer} ${s.region}`.toLowerCase().includes(ql)) return false;
          return true;
        });

        const allowedIds = new Set(filteredSAs.map((s) => s.emp_id));
        const saMatrix = new Map();
        for (const s of filteredSAs) {
          saMatrix.set(s.emp_id, { ...s, total: 0, onPlan: 0, wrong: 0, byDay: {} });
        }

        const normC = (v) => String(v || "").toLowerCase().replace(/\s+/g, " ").trim();
        const comStats = new Map();
        for (const c of p516.communes || []) {
          const key = `${normC(c.province)}|${normC(c.district)}|${normC(c.commune)}`;
          comStats.set(key, { ...c, total: 0, sas: new Set() });
        }

        let grandTotal = 0, grandOn = 0, grandWrong = 0;
        const dayTotals = {};
        for (const d of days) {
          dayTotals[d] = { total: 0, on: 0, wrong: 0 };
          for (const e of eventsByDay[d] || []) {
            const eid = String(e.staff_employee_id || e.reported_employee_id || e.employee_id || e.emp_id || "").trim();
            if (!allowedIds.has(eid)) continue;
            const row = saMatrix.get(eid);
            if (!row) continue;
            if (!row.byDay[d]) row.byDay[d] = { total: 0, on: 0, wrong: 0 };
            const ck = `${normC(e.province)}|${normC(e.district)}|${normC(e.commune)}`;
            let matchedCom = comStats.get(ck) || null;
            if (!matchedCom && e.commune) {
              for (const [, cs] of comStats) {
                if (normC(cs.commune) === normC(e.commune) && (!e.district || normC(cs.district) === normC(e.district))) {
                  matchedCom = cs;
                  break;
                }
              }
            }
            const isOn = e.in_516 === true || Boolean(matchedCom);
            row.total++; row.byDay[d].total++;
            dayTotals[d].total++; grandTotal++;
            if (isOn) { row.onPlan++; row.byDay[d].on++; dayTotals[d].on++; grandOn++; }
            else { row.wrong++; row.byDay[d].wrong++; dayTotals[d].wrong++; grandWrong++; }

            if (matchedCom) {
              matchedCom.total++;
              matchedCom.sas.add(eid);
            }
          }
        }

        const pctOn = grandTotal ? ((grandOn / grandTotal) * 100).toFixed(1) : "0.0";
        const dayShort = (d) => {
          const dt = new Date(`${d}T00:00:00Z`);
          return { wd: ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][dt.getUTCDay()], day: dt.getUTCDate() };
        };

        const comRows = [...comStats.values()].filter((c) => {
          if (!ql) return true;
          return `${c.province} ${c.district} ${c.commune} ${c.grade}`.toLowerCase().includes(ql);
        });

        let bodyHtml = "";
        if (activeTab === "matrix") {
          const dayHeadersTop = days.map((d) => {
            const { wd, day } = dayShort(d);
            const wk = wd === "Sat" || wd === "Sun";
            return `<th colspan="3" style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center;background:${wk ? "#ffedd5" : "#f8fafc"};color:#0f172a;font-size:11px"><div>${wd}</div><div style="font-size:12px;font-weight:700">${day}</div></th>`;
          }).join("");
          const dayHeadersSub = days.map(() =>
            `<th style="padding:5px 6px;border:1px solid #cbd5e1;background:#fff7ed;color:#c2410c;font-size:10px;white-space:nowrap">Total</th>` +
            `<th style="padding:5px 6px;border:1px solid #cbd5e1;background:#ecfdf5;color:#047857;font-size:10px;white-space:nowrap">On Plan</th>` +
            `<th style="padding:5px 6px;border:1px solid #cbd5e1;background:#eff6ff;color:#1d4ed8;font-size:10px;white-space:nowrap">Wrong</th>`
          ).join("");
          const grandCells = days.map((d) => {
            const t = dayTotals[d];
            return `<td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center;font-weight:700;background:#fff7ed;color:#c2410c">${t.total}</td>` +
              `<td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center;font-weight:700;background:#ecfdf5;color:#047857">${t.on}</td>` +
              `<td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center;font-weight:700;background:#eff6ff;color:#1d4ed8">${t.wrong}</td>`;
          }).join("");

          const rowsHtml = filteredSAs.map((s) => {
            const row = saMatrix.get(s.emp_id);
            const cells = days.map((d) => {
              const v = row.byDay[d] || { total: 0, on: 0, wrong: 0 };
              return `<td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:center;color:#334155">${v.total || 0}</td>` +
                `<td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:center;color:${v.on ? "#047857" : "#94a3b8"};font-weight:${v.on ? "700" : "400"}">${v.on || 0}</td>` +
                `<td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:center;color:${v.wrong ? "#dc2626" : "#94a3b8"};font-weight:${v.wrong ? "700" : "400"}">${v.wrong || 0}</td>`;
            }).join("");
            return `<tr>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;white-space:nowrap">${esc(s.region)}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;white-space:nowrap">${esc(s.dealer)}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;white-space:nowrap;font-family:monospace">${esc(s.emp_id)}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;white-space:nowrap;font-weight:600">${esc(s.name)}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;white-space:nowrap;font-size:11px;color:#0f766e">${esc(s.position)}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:center;font-weight:700;background:#f8fafc">${row.total}</td>
              ${cells}
            </tr>`;
          }).join("");

          bodyHtml = `<table style="width:max-content;min-width:100%;border-collapse:collapse;font-size:12px">
            <thead>
              <tr>
                <th colspan="5" style="padding:8px;border:1px solid #cbd5e1;background:#ea580c;color:#fff;font-size:13px">${esc(fromDate.slice(0,7))} · SA Critical Location (${filteredSAs.length} SA)</th>
                <th style="padding:8px;border:1px solid #cbd5e1;background:#94a3b8;color:#fff">Total</th>
                ${dayHeadersTop}
              </tr>
              <tr>
                <th style="padding:6px 8px;border:1px solid #cbd5e1;background:#dcfce7">Region</th>
                <th style="padding:6px 8px;border:1px solid #cbd5e1;background:#dcfce7">Dealer</th>
                <th style="padding:6px 8px;border:1px solid #cbd5e1;background:#dcfce7">ID</th>
                <th style="padding:6px 8px;border:1px solid #cbd5e1;background:#dcfce7">Name</th>
                <th style="padding:6px 8px;border:1px solid #cbd5e1;background:#dcfce7">Position</th>
                <th style="padding:6px 8px;border:1px solid #cbd5e1;background:#e2e8f0">Total Visit</th>
                ${dayHeadersSub}
              </tr>
              <tr>
                <th colspan="5" style="padding:6px 8px;border:1px solid #cbd5e1;background:#dcfce7;text-align:right">Grand Total (${filteredSAs.length} SA)</th>
                <th style="padding:6px 8px;border:1px solid #cbd5e1;background:#dcfce7;text-align:center">${grandTotal}</th>
                ${grandCells}
              </tr>
            </thead>
            <tbody>${rowsHtml || `<tr><td colspan="${6 + days.length * 3}" style="padding:24px;text-align:center;color:#64748b">No SA Critical Location records match filters.</td></tr>`}</tbody>
          </table>`;
        } else {
          const rowsHtml = comRows.map((c, idx) => {
            const visited = c.total > 0;
            return `<tr>
              <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0">${idx + 1}</td>
              <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-weight:700;color:#0f766e">${esc(c.grade)}</td>
              <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0">${esc(c.province)}</td>
              <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0">${esc(c.district)}</td>
              <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-weight:600">${esc(c.commune)}</td>
              <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;text-align:center;font-weight:700">${c.total}</td>
              <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;text-align:center">${c.sas.size}</td>
              <td style="padding:7px 10px;border-bottom:1px solid #e2e8f0">${visited ? `<span style="background:#dcfce7;color:#166534;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600">Visited</span>` : `<span style="background:#f1f5f9;color:#64748b;padding:2px 8px;border-radius:999px;font-size:11px">Not Visited</span>`}</td>
            </tr>`;
          }).join("");
          bodyHtml = `<table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead><tr style="background:#f8fafc;color:#475569;text-align:left">
              <th style="padding:9px 10px">#</th><th style="padding:9px 10px">Grade</th><th style="padding:9px 10px">Province</th><th style="padding:9px 10px">District</th><th style="padding:9px 10px">Commune (516)</th><th style="padding:9px 10px;text-align:center">Total Visit</th><th style="padding:9px 10px;text-align:center">SA Visited</th><th style="padding:9px 10px">Status</th>
            </tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>`;
        }

        page.innerHTML = `
          <div style="margin-bottom:12px">
            <h1 style="margin:0;font-size:20px;color:#0f172a">Count Visit by Commune · Daily On Plan / Wrong Plan Matrix</h1>
            <div style="font-size:12px;color:#64748b">Tracking <b>SA Critical Location</b> (${criticalSAs.length} SA) across <b>${(p516.communes || []).length} Priority Communes</b> — split into Total Visit, On Plan (516 Communes) and Wrong Plan per day.</div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px">
            <button id="sa-pc-tab-m" type="button" style="padding:7px 14px;border-radius:8px;border:1px solid #cbd5e1;background:${activeTab === "matrix" ? "#065f46" : "#fff"};color:${activeTab === "matrix" ? "#fff" : "#334155"};font-weight:700;cursor:pointer;font-size:12px">Daily Matrix (${filteredSAs.length})</button>
            <button id="sa-pc-tab-c" type="button" style="padding:7px 14px;border-radius:8px;border:1px solid #cbd5e1;background:${activeTab === "commune" ? "#065f46" : "#fff"};color:${activeTab === "commune" ? "#fff" : "#334155"};font-weight:700;cursor:pointer;font-size:12px">Commune Detail (${comRows.length})</button>
            <label style="font-size:12px;color:#475569">From <input id="sa-pc-from" type="date" value="${esc(fromDate)}" style="padding:6px 8px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px" /></label>
            <label style="font-size:12px;color:#475569">To <input id="sa-pc-to" type="date" value="${esc(toDate)}" style="padding:6px 8px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px" /></label>
            <button id="sa-pc-csv" type="button" style="padding:7px 14px;border-radius:8px;border:none;background:#6b8e7e;color:#fff;font-weight:700;cursor:pointer;font-size:12px">Export CSV</button>
          </div>

          <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:12px">
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px"><div style="font-size:11px;color:#64748b">Total Visit</div><div style="font-size:18px;font-weight:800;color:#0f172a">${grandTotal}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px"><div style="font-size:11px;color:#64748b">On Plan (516 Communes)</div><div style="font-size:18px;font-weight:800;color:#047857">${grandOn} <span style="font-size:13px">(${pctOn}%)</span></div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px"><div style="font-size:11px;color:#64748b">Wrong Plan (Outside 516)</div><div style="font-size:18px;font-weight:800;color:#dc2626">${grandWrong}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px"><div style="font-size:11px;color:#64748b">SA Critical Location · Days</div><div style="font-size:18px;font-weight:800;color:#0f172a">${filteredSAs.length} SA · ${days.length}d</div></div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px;margin-bottom:12px">
            <select id="sa-pc-reg" style="padding:6px 8px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px"><option value="">All Regions</option>${regions.map((r) => `<option value="${esc(r)}"${r === regionFilter ? " selected" : ""}>${esc(r)}</option>`).join("")}</select>
            <select id="sa-pc-dlr" style="padding:6px 8px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px"><option value="">All Dealers</option>${dealers.map((d) => `<option value="${esc(d)}"${d === dealerFilter ? " selected" : ""}>${esc(d)}</option>`).join("")}</select>
            <input id="sa-pc-q" type="search" value="${esc(searchQ)}" placeholder="Employee ID, Name, Dealer, Commune…" style="flex:1;min-width:220px;padding:6px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px" />
            <button id="sa-pc-clear" type="button" style="padding:6px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;cursor:pointer;font-size:12px">Clear</button>
          </div>

          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:auto">${bodyHtml}</div>`;

        page.querySelector("#sa-pc-tab-m").onclick = () => { activeTab = "matrix"; draw(); };
        page.querySelector("#sa-pc-tab-c").onclick = () => { activeTab = "commune"; draw(); };
        page.querySelector("#sa-pc-from").onchange = (ev) => { fromDate = ev.target.value || today; if (fromDate > toDate) toDate = fromDate; setSharedFilters({ fromDate, toDate }); loadAndDraw(); };
        page.querySelector("#sa-pc-to").onchange = (ev) => { toDate = ev.target.value || today; if (toDate < fromDate) fromDate = toDate; setSharedFilters({ fromDate, toDate }); loadAndDraw(); };
        page.querySelector("#sa-pc-reg").onchange = (ev) => { regionFilter = ev.target.value; dealerFilter = ""; setSharedFilters({ region: regionFilter, dealer: "" }); draw(); };
        page.querySelector("#sa-pc-dlr").onchange = (ev) => { dealerFilter = ev.target.value; setSharedFilters({ dealer: dealerFilter }); draw(); };
        page.querySelector("#sa-pc-q").oninput = (ev) => { searchQ = ev.target.value; draw(); };
        page.querySelector("#sa-pc-clear").onclick = () => { regionFilter = ""; dealerFilter = ""; searchQ = ""; setSharedFilters({ region: "", dealer: "" }); draw(); };
        page.querySelector("#sa-pc-csv").onclick = () => {
          const lines = [];
          if (activeTab === "matrix") {
            const hdr = ["Region", "Dealer", "ID", "Name", "Position", "Total Visit", ...days.flatMap((d) => [`${d} Total`, `${d} On Plan`, `${d} Wrong`])];
            lines.push(hdr.join(","));
            for (const s of filteredSAs) {
              const row = saMatrix.get(s.emp_id);
              const vals = [s.region, s.dealer, s.emp_id, `"${s.name.replace(/"/g, '""')}"`, `"${s.position}"`, row.total, ...days.flatMap((d) => { const v = row.byDay[d] || { total: 0, on: 0, wrong: 0 }; return [v.total, v.on, v.wrong]; })];
              lines.push(vals.join(","));
            }
          } else {
            lines.push(["No", "Grade", "Province", "District", "Commune", "Total Visit", "SA Visited", "Status"].join(","));
            comRows.forEach((c, i) => lines.push([i + 1, c.grade, `"${c.province}"`, `"${c.district}"`, `"${c.commune}"`, c.total, c.sas.size, c.total > 0 ? "Visited" : "Not Visited"].join(",")));
          }
          const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = `performance-commune-516-${fromDate}_to_${toDate}.csv`;
          a.click();
        };
      }
      draw();
    }
    loadAndDraw();
  }

  function renderCustomPage() {
    renderSidebarItems();
    const h = location.hash || "";
    if (h === "#plan-sa") {
      renderPlanSaPage();
    } else if (h === "#performance-commune") {
      renderPerformanceCommunePage();
    } else if (h.startsWith("#controller/")) {
      const name = decodeURIComponent(h.slice("#controller/".length));
      renderControllerSubPage(name);
    } else {
      hideCustomPage();
      setTimeout(applySharedFiltersToCurrentPage, 160);
      setTimeout(applySharedFiltersToCurrentPage, 550);
    }
  }

  // =========================================================================
  // 4. GLOBAL LINKED FILTERS ACROSS ALL PAGES (Region, Dealer, From/To Date)
  // =========================================================================
  function isRegionSelect(sel) {
    if (!sel || sel.tagName !== "SELECT") return false;
    const txt = Array.from(sel.options).map((o) => o.textContent.trim()).join("|");
    return /All regions/i.test(txt) && /\bR1\b/.test(txt);
  }
  function isDealerSelect(sel) {
    if (!sel || sel.tagName !== "SELECT") return false;
    const first = sel.options[0]?.textContent?.trim() || "";
    return /^All dealers/i.test(first);
  }
  function dateKind(inp) {
    if (!inp || inp.tagName !== "INPUT" || inp.type !== "date") return "";
    const lbl = (inp.closest("label")?.textContent || "").toLowerCase();
    if (lbl.includes("from")) return "fromDate";
    if (lbl.includes("to")) return "toDate";
    return "";
  }

  function setNativeVal(el, val) {
    if (!el || el.value === val) return false;
    const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc?.set) desc.set.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function applySharedFiltersToCurrentPage() {
    if (location.hash === "#plan-sa" || location.hash.startsWith("#controller/")) return;
    const sf = getSharedFilters();
    state.applyingFilters = true;
    try {
      const selects = document.querySelectorAll("main select, section select");
      let regSel = null, dlrSel = null;
      selects.forEach((s) => {
        if (isRegionSelect(s)) regSel = s;
        else if (isDealerSelect(s)) dlrSel = s;
      });
      if (regSel && sf.region !== undefined) {
        const hasOpt = Array.from(regSel.options).some((o) => o.value === sf.region);
        if (hasOpt) setNativeVal(regSel, sf.region);
      }
      if (dlrSel && sf.dealer) {
        setTimeout(() => {
          const hasOpt = Array.from(dlrSel.options).some((o) => o.value === sf.dealer);
          if (hasOpt) {
            state.applyingFilters = true;
            setNativeVal(dlrSel, sf.dealer);
            state.applyingFilters = false;
          }
        }, 120);
      }
      document.querySelectorAll('main input[type="date"], section input[type="date"]').forEach((inp) => {
        const k = dateKind(inp);
        if (k && sf[k] && inp.value !== sf[k]) setNativeVal(inp, sf[k]);
      });
    } finally {
      setTimeout(() => { state.applyingFilters = false; }, 220);
    }
  }

  document.addEventListener("change", (e) => {
    if (state.applyingFilters) return;
    const t = e.target;
    if (!t || t.closest("#sa-auth-gate") || t.closest("#sa-custom-page")) return;
    if (isRegionSelect(t)) setSharedFilters({ region: t.value });
    else if (isDealerSelect(t)) setSharedFilters({ dealer: t.value });
    else {
      const dk = dateKind(t);
      if (dk) setSharedFilters({ [dk]: t.value });
    }
  }, true);

  // =========================================================================
  // 5. LIVE MAP: Hide Filters / Hide Panel / Full Screen Map Toggle Controls
  // =========================================================================
  const mapUi = { hideTop: false, hidePanel: false, fullScreen: false };

  function ensureMapToggleCss() {
    if (document.getElementById("sa-map-toggle-css")) return;
    const st = document.createElement("style");
    st.id = "sa-map-toggle-css";
    st.textContent = `
      body.sa-app-full .shell { grid-template-columns: 1fr !important; }
      body.sa-app-full .shell > aside,
      body.sa-app-full header.topbar,
      body.sa-app-full .page-head { display: none !important; }
      body.sa-app-full main { margin-left: 0 !important; width: 100% !important; max-width: none !important; }
      body.sa-app-full .page-content { max-width: none !important; width: 100% !important; padding: 8px 12px 12px !important; margin: 0 !important; }
      body.sa-app-full .live-map-section { padding: 0 !important; gap: 8px !important; }
      body.sa-app-full .field-map,
      body.sa-app-full .map-canvas { height: calc(100vh - 215px) !important; min-height: 520px !important; }
      body.sa-app-full .sa-hide-top .field-map,
      body.sa-app-full .sa-hide-top .map-canvas { height: calc(100vh - 78px) !important; min-height: calc(100vh - 78px) !important; }
      .sa-hide-top .map-filter-panel,
      .sa-hide-top .map-coverage { display: none !important; }
      .sa-hide-top .field-map,
      .sa-hide-top .map-canvas { height: calc(100vh - 165px) !important; min-height: 540px !important; }
      .sa-hide-panel .map-workspace,
      .sa-hide-panel .live-map-layout,
      .sa-hide-panel .map-split { grid-template-columns: 1fr !important; }
      .sa-hide-panel .map-workspace > :last-child,
      .sa-hide-panel .live-map-layout > :last-child,
      .sa-hide-panel .map-split > :last-child { display: none !important; }
      .sa-map-tbtn { border: 1px solid #cbd5e1; background: #fff; color: #334155; border-radius: 7px; padding: 4px 9px; font-size: 12px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
      .sa-map-tbtn.active { background: #0f766e; color: #fff; border-color: #0f766e; }
    `;
    document.head.appendChild(st);
  }

  function applyMapLayoutClasses() {
    const isLiveMap = !location.hash || location.hash.startsWith("#live-map");
    document.body.classList.toggle("sa-app-full", isLiveMap && mapUi.fullScreen);

    const sec = document.querySelector(".live-map-section");
    if (!sec) return;
    sec.classList.toggle("sa-hide-top", mapUi.hideTop);
    sec.classList.toggle("sa-hide-panel", mapUi.hidePanel);

    // Also explicitly toggle right-side Employees/Route panel regardless of CSS grid class name
    const mapCard = sec.querySelector(".field-map")?.closest("section, .panel, div");
    const gridParent = mapCard?.parentElement;
    if (gridParent && gridParent.children.length >= 2) {
      const rightPanel = gridParent.children[1];
      if (rightPanel && rightPanel !== mapCard) {
        rightPanel.style.display = mapUi.hidePanel ? "none" : "";
        gridParent.style.gridTemplateColumns = mapUi.hidePanel ? "1fr" : "";
      }
    }

    const bTop = document.getElementById("sa-btn-hide-top");
    const bPanel = document.getElementById("sa-btn-hide-panel");
    const bFull = document.getElementById("sa-btn-full-map");
    if (bTop) { bTop.classList.toggle("active", mapUi.hideTop); bTop.textContent = mapUi.hideTop ? "Show Filters" : "Hide Filters"; }
    if (bPanel) { bPanel.classList.toggle("active", mapUi.hidePanel); bPanel.textContent = mapUi.hidePanel ? "Show Panel" : "Hide Panel"; }
    if (bFull) {
      bFull.classList.toggle("active", mapUi.fullScreen);
      bFull.textContent = mapUi.fullScreen ? "✕ Exit Full" : "⛶ Full Map";
    }
    setTimeout(() => window.dispatchEvent(new Event("resize")), 60);
    setTimeout(() => window.dispatchEvent(new Event("resize")), 220);
  }

  function injectMapToggleButtons() {
    if (location.hash && !location.hash.startsWith("#live-map")) return;
    const sec = document.querySelector(".live-map-section");
    if (!sec || document.getElementById("sa-map-toggles")) return;
    const h2 = Array.from(sec.querySelectorAll("h2")).find((el) => /Check-in map/i.test(el.textContent || ""));
    const headerRow = h2?.parentElement?.parentElement;
    if (!headerRow) return;
    ensureMapToggleCss();
    const wrap = document.createElement("div");
    wrap.id = "sa-map-toggles";
    wrap.style.cssText = "display:inline-flex;align-items:center;gap:6px;margin-left:auto;margin-right:10px;flex-wrap:wrap;";
    wrap.innerHTML = `
      <button id="sa-btn-hide-top" type="button" class="sa-map-tbtn">Hide Filters</button>
      <button id="sa-btn-hide-panel" type="button" class="sa-map-tbtn">Hide Panel</button>
      <button id="sa-btn-full-map" type="button" class="sa-map-tbtn">⛶ Full Map</button>
    `;
    headerRow.insertBefore(wrap, headerRow.lastElementChild);
    wrap.querySelector("#sa-btn-hide-top").onclick = () => { mapUi.hideTop = !mapUi.hideTop; applyMapLayoutClasses(); };
    wrap.querySelector("#sa-btn-hide-panel").onclick = () => { mapUi.hidePanel = !mapUi.hidePanel; applyMapLayoutClasses(); };
    wrap.querySelector("#sa-btn-full-map").onclick = () => {
      mapUi.fullScreen = !mapUi.fullScreen;
      applyMapLayoutClasses();
    };
    applyMapLayoutClasses();
  }

  // =========================================================================
  // 6. BOOTSTRAP
  // =========================================================================
  window.addEventListener("hashchange", renderCustomPage);
  const obs = new MutationObserver(() => {
    if (!document.getElementById("sa-nav-plan-sa") || !document.getElementById("sa-ctrl-subnav")) {
      renderSidebarItems();
    }
    if (!document.getElementById("sa-map-toggles")) {
      injectMapToggleButtons();
    }
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });

  loadWorkspace();
  checkAuth();
  setTimeout(() => { renderCustomPage(); injectMapToggleButtons(); }, 350);
})();
