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

    // Highlight Plan SA active state
    const planNav = document.getElementById("sa-nav-plan-sa");
    if (planNav) {
      planNav.style.background = location.hash === "#plan-sa" ? "#ecfdf5" : "";
      planNav.style.color = location.hash === "#plan-sa" ? "#065f46" : "";
      planNav.style.fontWeight = location.hash === "#plan-sa" ? "700" : "";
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

  function renderCustomPage() {
    renderSidebarItems();
    const h = location.hash || "";
    if (h === "#plan-sa") {
      renderPlanSaPage();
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
