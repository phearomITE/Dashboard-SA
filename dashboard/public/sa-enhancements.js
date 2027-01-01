// dashboard/public/sa-enhancements.js
// Adds:
//  1. Email + 6-digit Verify Code Sign-In with Telegram Approve_View_Page approval & per-Controller access control
//  2. New "Plan SA" page (#plan-sa) showing monthly SA Route Plans (Villages + Converted Communes + CSV Export)
//  3. Controller Sub-Pages (#controller/<name>) showing Wrong Plan Alerts per Controller

(function () {
  const AUTH_TOKEN_KEY = "sa_auth_token_v1";
  const AUTH_CACHE_KEY = "sa_auth_profile_v1";

  const OPEN_AUTH = {
    checked: true,
    authenticated: true,
    email: "SA Operations Admin",
    status: "approved",
    scope: "ALL",
    label: "All Pages (Open Access)",
  };

  function loadCachedAuth() {
    return { ...OPEN_AUTH };
  }

  const state = {
    auth: loadCachedAuth(),
    workspace: null,
    routePlan: null,
    controllersGrouped: [], // [{ name, regions: ['R1'], telegram_id }]
    pollTimer: null,
  };

  function todayICT() {
    return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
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
  // 1. OPEN ACCESS (Sign-in gate disabled — 0 D1 / 0 KV auth calls)
  // =========================================================================
  async function checkAuth() {
    state.auth = { ...OPEN_AUTH };
    renderAuthOverlay();
    renderSidebarItems();
    renderCustomPage();
  }

  function renderAuthOverlay() {
    const el = document.getElementById("sa-auth-gate");
    if (el) el.remove();
    const badge = document.getElementById("sa-user-badge");
    if (badge) badge.remove();
  }

  async function doLogout() {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_CACHE_KEY);
  }

  function renderSidebarAccountBadge() {
    const badge = document.getElementById("sa-user-badge");
    if (badge) badge.remove();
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
    // 0. Add "Performance Commune" & "Commune First Check" sub-links right under Overview link
    const ovLink = document.querySelector('a[href="#overview"], a[href*="#overview"]');
    if (ovLink && !document.getElementById("sa-ov-subnav")) {
      const ovWrap = document.createElement("div");
      ovWrap.id = "sa-ov-subnav";
      ovWrap.style.cssText = "display:flex;flex-direction:column;gap:2px;margin:2px 0 6px 18px;padding-left:10px;border-left:2px solid #e2e8f0;";
      ovWrap.innerHTML =
        `<a id="sa-nav-perf-commune" href="#performance-commune" style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;border-radius:7px;font-size:12px;text-decoration:none;color:#475569;font-weight:500"><span>Performance Commune</span><span style="font-size:10px;color:#047857;font-weight:700">516</span></a>` +
        `<a id="sa-nav-commune-first-check" href="#commune-first-check" style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;border-radius:7px;font-size:12px;text-decoration:none;color:#475569;font-weight:500"><span>Commune First Check</span></a>`;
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
    const cfcNav = document.getElementById("sa-nav-commune-first-check");
    if (cfcNav) {
      cfcNav.style.background = location.hash === "#commune-first-check" ? "#ecfdf5" : "";
      cfcNav.style.color = location.hash === "#commune-first-check" ? "#065f46" : "#475569";
      cfcNav.style.fontWeight = location.hash === "#commune-first-check" ? "700" : "500";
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

    let selDay = String(Number(today.slice(8, 10)));
    let selReg = "";
    let selDealer = "";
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
      page.querySelector("#sa-p-reg").onchange = (e) => { selReg = e.target.value; selDealer = ""; draw(); };
      page.querySelector("#sa-p-dlr").onchange = (e) => { selDealer = e.target.value; draw(); };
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

    let day = todayICT();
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
        page.querySelector("#sa-c-day").onchange = (ev) => { day = ev.target.value; loadAndDraw(); };
        page.querySelector("#sa-c-q").oninput = (ev) => { q = ev.target.value; drawTable(); };
        page.querySelectorAll(".sa-goto-map").forEach((btn) => {
          btn.onclick = () => {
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
    const monthStart = `${today.slice(0, 8)}01`;
    let fromDate = monthStart;
    let toDate = today;
    if (fromDate > toDate) fromDate = toDate;
    let regionFilter = "";
    let dealerFilter = "";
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
        page.querySelector("#sa-pc-from").onchange = (ev) => { fromDate = ev.target.value || today; if (fromDate > toDate) toDate = fromDate; loadAndDraw(); };
        page.querySelector("#sa-pc-to").onchange = (ev) => { toDate = ev.target.value || today; if (toDate < fromDate) fromDate = toDate; loadAndDraw(); };
        page.querySelector("#sa-pc-reg").onchange = (ev) => { regionFilter = ev.target.value; dealerFilter = ""; draw(); };
        page.querySelector("#sa-pc-dlr").onchange = (ev) => { dealerFilter = ev.target.value; draw(); };
        page.querySelector("#sa-pc-q").oninput = (ev) => { searchQ = ev.target.value; draw(); };
        page.querySelector("#sa-pc-clear").onclick = () => { regionFilter = ""; dealerFilter = ""; searchQ = ""; draw(); };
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

  async function renderCommuneFirstCheckPage() {
    const page = mountCustomPage();
    if (!page) return;
    let selectedDate = todayICT();
    let regionFilter = "";
    let dealerFilter = "";
    let statusFilter = "";
    let searchQ = "";
    let activeTab = "detail";

    page.innerHTML = `<div style="padding:40px;text-align:center;color:#64748b">Loading Commune First Check · Priority 516 Communes (SA Critical Location)…</div>`;

    let p516 = { communes: [], sa_roles: {} };
    let workspace = { roster: [] };
    try {
      const [pRes, wRes] = await Promise.all([
        apiJson("/api/priority-516").catch(() => ({ communes: [], sa_roles: {} })),
        apiJson("/api/workspace").catch(() => ({ roster: [] })),
      ]);
      p516 = pRes || p516;
      workspace = wRes || workspace;
    } catch {}

    const rosterByEmpId = new Map();
    for (const r of workspace.roster || []) {
      const eid = String(r.employee_id || "").trim();
      if (eid) rosterByEmpId.set(eid, r);
    }

    const criticalMap = new Map();
    for (const [empId, r] of Object.entries(p516.sa_roles || {})) {
      if (!r || !(r.crit || r.is_critical)) continue;
      const eid = String(empId).trim();
      const ws = rosterByEmpId.get(eid) || null;
      criticalMap.set(eid, {
        emp_id: eid,
        telegram_id: String(ws?.telegram_id || "").trim(),
        name: r.name || ws?.name || eid,
        region: String(r.region || ws?.region || "").toUpperCase(),
        dealer: String(r.dealer || ws?.dealer || "").toUpperCase(),
        position: r.role || ws?.position || "SA Critical Location",
        leave_start: ws?.leave_start || null,
        leave_end: ws?.leave_end || null,
        leave_reason: ws?.leave_reason || null,
      });
    }
    for (const r of workspace.roster || []) {
      if (String(r.position || "").trim().toLowerCase() !== "sa critical location") continue;
      const eid = String(r.employee_id || "").trim();
      if (!eid || criticalMap.has(eid)) continue;
      criticalMap.set(eid, {
        emp_id: eid,
        telegram_id: String(r.telegram_id || "").trim(),
        name: r.name || eid,
        region: String(r.region || "").toUpperCase(),
        dealer: String(r.dealer || "").toUpperCase(),
        position: r.position || "SA Critical Location",
        leave_start: r.leave_start || null,
        leave_end: r.leave_end || null,
        leave_reason: r.leave_reason || null,
      });
    }

    const criticalSAs = [...criticalMap.values()].sort(
      (a, b) => a.region.localeCompare(b.region) || a.dealer.localeCompare(b.dealer) || a.name.localeCompare(b.name)
    );

    const normC = (v) => String(v || "").toLowerCase().replace(/\s+/g, " ").trim();
    const com516List = (p516.communes || []).map((c) => ({
      ...c,
      _c: normC(c.commune),
      _d: normC(c.district),
    }));
    const isIn516 = (ev) => {
      if (ev.in_516 === true) return true;
      if (ev.wrong_plan === true || ev.wrong_plan_516 === true) return false;
      const ec = normC(ev.commune);
      if (!ec) return false;
      const ed = normC(ev.district);
      return com516List.some((c) => c._c === ec && (!ed || !c._d || c._d === ed));
    };

    const fmtDisplayDate = (iso) => {
      const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
      return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
    };
    const isOnAL = (sa, dateIso) => {
      if (!sa.leave_start || !sa.leave_end) return false;
      const s = String(sa.leave_start).slice(0, 10);
      const e = String(sa.leave_end).slice(0, 10);
      return Boolean(s && e && dateIso >= s && dateIso <= e);
    };

    let liveData = { events: [], reasons: {} };

    async function loadDay(forceFresh = false) {
      page.innerHTML = `<div style="padding:40px;text-align:center;color:#64748b">Loading Commune First Check for ${esc(fmtDisplayDate(selectedDate))}…</div>`;
      try {
        const qs = forceFresh ? `&_t=${Date.now()}` : "";
        liveData = await apiJson(`/api/live-map?from_date=${encodeURIComponent(selectedDate)}&to_date=${encodeURIComponent(selectedDate)}${qs}`);
      } catch {
        liveData = { events: [], reasons: {} };
      }
      draw();
    }

    function xmlEsc(v) {
      return String(v == null ? "" : v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function buildRows() {
      const eventsByEmp = new Map();
      const eventsByTid = new Map();
      for (const e of liveData.events || []) {
        const eid = String(e.staff_employee_id || e.reported_employee_id || "").trim();
        const tid = String(e.employee_id || "").trim();
        if (eid) {
          if (!eventsByEmp.has(eid)) eventsByEmp.set(eid, []);
          eventsByEmp.get(eid).push(e);
        }
        if (tid) {
          if (!eventsByTid.has(tid)) eventsByTid.set(tid, []);
          eventsByTid.get(tid).push(e);
        }
      }
      const reasonsObj = liveData.reasons && typeof liveData.reasons === "object" ? liveData.reasons : {};

      return criticalSAs.map((sa) => {
        const evs = (eventsByEmp.get(sa.emp_id) || (sa.telegram_id ? eventsByTid.get(sa.telegram_id) : null) || [])
          .slice()
          .sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
        const outletVisit = evs.length;
        let onPlanVisits = 0;
        let wrongPlanVisits = 0;
        for (const ev of evs) {
          if (isIn516(ev)) onPlanVisits++;
          else wrongPlanVisits++;
        }
        const firstEv = evs[0] || null;
        const firstTime = firstEv ? String(firstEv.at || "").slice(11, 16) || "—" : "—";
        const firstCommune = firstEv ? String(firstEv.commune || "").trim() || "—" : "—";
        const alActive = isOnAL(sa, selectedDate);
        let status = "No Check-In";
        if (outletVisit > 0) {
          status = isIn516(firstEv) ? "On Plan" : "Wrong Plan";
        } else if (alActive) {
          status = "AL";
        }

        const tidFromEv = firstEv ? String(firstEv.employee_id || "").trim() : "";
        const rawReasons =
          (sa.telegram_id && reasonsObj[sa.telegram_id]) ||
          (tidFromEv && reasonsObj[tidFromEv]) ||
          reasonsObj[sa.emp_id] ||
          [];
        const cleanReasons = (Array.isArray(rawReasons) ? rawReasons : [rawReasons])
          .map((x) => String(x || "").trim())
          .filter(Boolean);
        let reason = "—";
        if (wrongPlanVisits > 0) {
          reason = cleanReasons.length ? cleanReasons.join(" | ") : "Awaiting reason";
        } else if (status === "AL") {
          reason = sa.leave_reason || "Annual Leave (AL)";
        }

        return {
          region: sa.region,
          dealer: sa.dealer,
          emp_id: sa.emp_id,
          name: sa.name,
          outletVisit,
          onPlanVisits,
          wrongPlanVisits,
          firstTime,
          firstCommune,
          status,
          reason,
        };
      });
    }

    function draw() {
      const allRows = buildRows();
      const regions = [...new Set(allRows.map((r) => r.region).filter(Boolean))].sort();
      const dealers = [...new Set(allRows.filter((r) => !regionFilter || r.region === regionFilter).map((r) => r.dealer).filter(Boolean))].sort();
      const ql = searchQ.trim().toLowerCase();

      const filtered = allRows.filter((r) => {
        if (regionFilter && r.region !== regionFilter) return false;
        if (dealerFilter && r.dealer !== dealerFilter) return false;
        if (statusFilter && r.status !== statusFilter) return false;
        if (ql && !`${r.region} ${r.dealer} ${r.emp_id} ${r.name} ${r.firstCommune} ${r.reason}`.toLowerCase().includes(ql)) return false;
        return true;
      });

      const totalRoster = filtered.length;
      const onPlanCount = filtered.filter((r) => r.status === "On Plan").length;
      const wrongPlanCount = filtered.filter((r) => r.status === "Wrong Plan").length;
      const alCount = filtered.filter((r) => r.status === "AL").length;
      const noCheckInCount = filtered.filter((r) => r.status === "No Check-In").length;
      const totalOutletVisit = filtered.reduce((acc, r) => acc + r.outletVisit, 0);
      const checkedInTotal = onPlanCount + wrongPlanCount;
      const onPlanPct = checkedInTotal > 0 ? Math.round((onPlanCount / checkedInTotal) * 100) : 0;

      const regMap = new Map();
      for (const r of filtered) {
        const reg = r.region || "OTHER";
        if (!regMap.has(reg)) {
          regMap.set(reg, { region: reg, total: 0, checkedIn: 0, onPlan: 0, wrongPlan: 0, al: 0, noCheckIn: 0, visits: 0 });
        }
        const g = regMap.get(reg);
        g.total++;
        g.visits += r.outletVisit;
        if (r.status === "On Plan") { g.checkedIn++; g.onPlan++; }
        else if (r.status === "Wrong Plan") { g.checkedIn++; g.wrongPlan++; }
        else if (r.status === "AL") { g.al++; }
        else { g.noCheckIn++; }
      }
      const regRows = [...regMap.values()].sort((a, b) => a.region.localeCompare(b.region));

      const statusBadge = (st) => {
        if (st === "On Plan") return `<span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#dcfce7;color:#15803d">On Plan</span>`;
        if (st === "Wrong Plan") return `<span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#fee2e2;color:#b91c1c">Wrong Plan</span>`;
        if (st === "AL") return `<span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#fef3c7;color:#b45309">AL</span>`;
        return `<span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:600;background:#f1f5f9;color:#64748b">No Check-In</span>`;
      };

      let tableHtml = "";
      if (activeTab === "detail") {
        const bodyRows = filtered.map((r) => `
          <tr style="border-bottom:1px solid #f1f5f9">
            <td style="padding:10px 12px;font-weight:700;color:#0f172a;white-space:nowrap">${esc(r.region)}</td>
            <td style="padding:10px 12px;font-weight:700;color:#0f172a;white-space:nowrap">${esc(r.dealer)}</td>
            <td style="padding:10px 12px;font-family:monospace;font-size:12px;color:#334155;white-space:nowrap">${esc(r.emp_id)}</td>
            <td style="padding:10px 12px;font-weight:600;color:#0f172a;white-space:nowrap">${esc(r.name)}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:700;color:#0f172a">${r.outletVisit}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:${r.onPlanVisits ? "700" : "400"};color:${r.onPlanVisits ? "#047857" : "#94a3b8"}">${r.onPlanVisits}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:${r.wrongPlanVisits ? "700" : "400"};color:${r.wrongPlanVisits ? "#dc2626" : "#94a3b8"}">${r.wrongPlanVisits}</td>
            <td style="padding:10px 12px;text-align:center;color:#334155;white-space:nowrap">${esc(r.firstTime)}</td>
            <td style="padding:10px 12px;color:#0f172a;white-space:nowrap">${esc(r.firstCommune)}</td>
            <td style="padding:10px 12px;text-align:center;white-space:nowrap">${statusBadge(r.status)}</td>
            <td style="padding:10px 12px;color:${r.reason === "Awaiting reason" ? "#94a3b8" : "#334155"};font-size:12px;max-width:260px;white-space:normal;word-break:break-word">${esc(r.reason)}</td>
          </tr>`).join("");

        tableHtml = `
          <table style="width:100%;border-collapse:collapse;font-size:12.5px">
            <thead>
              <tr style="background:#0f5c43;color:#ffffff;text-align:left">
                <th style="padding:11px 12px;white-space:nowrap">Region</th>
                <th style="padding:11px 12px;white-space:nowrap">Dealer</th>
                <th style="padding:11px 12px;white-space:nowrap">Employees ID</th>
                <th style="padding:11px 12px;white-space:nowrap">Sale Name</th>
                <th style="padding:11px 12px;text-align:center;white-space:nowrap">Outlet Visit</th>
                <th style="padding:11px 12px;text-align:center;white-space:nowrap">On Plan</th>
                <th style="padding:11px 12px;text-align:center;white-space:nowrap">Wrong Plan</th>
                <th style="padding:11px 12px;text-align:center;white-space:nowrap">First Time Check In</th>
                <th style="padding:11px 12px;white-space:nowrap">Commune First Check</th>
                <th style="padding:11px 12px;text-align:center;white-space:nowrap">Status</th>
                <th style="padding:11px 12px;white-space:nowrap">Reason</th>
              </tr>
            </thead>
            <tbody>${bodyRows || `<tr><td colspan="11" style="padding:28px;text-align:center;color:#64748b">No SA Critical Location records match filters.</td></tr>`}</tbody>
          </table>`;
      } else {
        const regBody = regRows.map((g) => {
          const pct = g.checkedIn > 0 ? ((g.onPlan / g.checkedIn) * 100).toFixed(1) : "0.0";
          return `<tr style="border-bottom:1px solid #f1f5f9">
            <td style="padding:10px 12px;font-weight:700;color:#0f172a">${esc(g.region)}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:600">${g.total}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:600">${g.checkedIn}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:700;color:#047857">${g.onPlan}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:700;color:#dc2626">${g.wrongPlan}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:700;color:#b45309">${g.al}</td>
            <td style="padding:10px 12px;text-align:center;color:#64748b">${g.noCheckIn}</td>
            <td style="padding:10px 12px;text-align:center;font-weight:700;color:#047857">${pct}%</td>
            <td style="padding:10px 12px;text-align:center;font-weight:700;color:#0f172a">${g.visits}</td>
          </tr>`;
        }).join("");
        const grandPct = checkedInTotal > 0 ? ((onPlanCount / checkedInTotal) * 100).toFixed(1) : "0.0";
        tableHtml = `
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead>
              <tr style="background:#0f5c43;color:#ffffff;text-align:left">
                <th style="padding:11px 12px">Region</th>
                <th style="padding:11px 12px;text-align:center">Total SA Critical</th>
                <th style="padding:11px 12px;text-align:center">SA Checked In</th>
                <th style="padding:11px 12px;text-align:center">On Plan (516)</th>
                <th style="padding:11px 12px;text-align:center">Wrong Plan</th>
                <th style="padding:11px 12px;text-align:center">AL</th>
                <th style="padding:11px 12px;text-align:center">No Check-In</th>
                <th style="padding:11px 12px;text-align:center">On Plan %</th>
                <th style="padding:11px 12px;text-align:center">Total Outlet Visit</th>
              </tr>
            </thead>
            <tbody>
              ${regBody}
              <tr style="background:#ecfdf5;font-weight:800;border-top:2px solid #0f5c43">
                <td style="padding:11px 12px;color:#065f46">Grand Total</td>
                <td style="padding:11px 12px;text-align:center">${totalRoster}</td>
                <td style="padding:11px 12px;text-align:center">${checkedInTotal}</td>
                <td style="padding:11px 12px;text-align:center;color:#047857">${onPlanCount}</td>
                <td style="padding:11px 12px;text-align:center;color:#dc2626">${wrongPlanCount}</td>
                <td style="padding:11px 12px;text-align:center;color:#b45309">${alCount}</td>
                <td style="padding:11px 12px;text-align:center;color:#64748b">${noCheckInCount}</td>
                <td style="padding:11px 12px;text-align:center;color:#047857">${grandPct}%</td>
                <td style="padding:11px 12px;text-align:center">${totalOutletVisit}</td>
              </tr>
            </tbody>
          </table>`;
      }

      page.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:14px">
          <div>
            <h1 style="margin:0;font-size:20px;font-weight:800;color:#0f172a">Commune First Check · Priority 516 Communes</h1>
            <div style="font-size:12px;color:#64748b;margin-top:2px">Tracking <b>SA Critical Location</b> (${criticalSAs.length} SA). On Plan and Wrong Plan classify each employee's first visit against the Priority 516 list.</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
            <button id="sa-cfc-tab-d" type="button" style="padding:8px 14px;border-radius:8px;border:1px solid #cbd5e1;background:${activeTab === "detail" ? "#0f5c43" : "#fff"};color:${activeTab === "detail" ? "#fff" : "#334155"};font-weight:700;cursor:pointer;font-size:12px">Commune Detail (${filtered.length})</button>
            <button id="sa-cfc-tab-r" type="button" style="padding:8px 14px;border-radius:8px;border:1px solid #cbd5e1;background:${activeTab === "region" ? "#0f5c43" : "#fff"};color:${activeTab === "region" ? "#fff" : "#334155"};font-weight:700;cursor:pointer;font-size:12px">Summary by Region (${regRows.length})</button>
            <button id="sa-cfc-refresh" type="button" style="padding:8px 14px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-weight:600;cursor:pointer;font-size:12px">Refresh</button>
            <button id="sa-cfc-export" type="button" style="padding:8px 14px;border-radius:8px;border:none;background:#0f5c43;color:#fff;font-weight:700;cursor:pointer;font-size:12px">⬇ Export Excel (.xls)</button>
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;margin-bottom:14px">
          <div style="display:flex;flex-direction:column;gap:4px">
            <label style="font-size:11px;font-weight:600;color:#64748b">Date (ICT)</label>
            <input id="sa-cfc-date" type="date" value="${esc(selectedDate)}" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px" />
          </div>
          <div style="display:flex;flex-direction:column;gap:4px">
            <label style="font-size:11px;font-weight:600;color:#64748b">Region</label>
            <select id="sa-cfc-reg" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px;min-width:130px"><option value="">All Regions (${regions.length})</option>${regions.map((r) => `<option value="${esc(r)}"${r === regionFilter ? " selected" : ""}>${esc(r)}</option>`).join("")}</select>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px">
            <label style="font-size:11px;font-weight:600;color:#64748b">Dealer</label>
            <select id="sa-cfc-dlr" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px;min-width:140px"><option value="">All Dealers (${dealers.length})</option>${dealers.map((d) => `<option value="${esc(d)}"${d === dealerFilter ? " selected" : ""}>${esc(d)}</option>`).join("")}</select>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px">
            <label style="font-size:11px;font-weight:600;color:#64748b">Status (516)</label>
            <select id="sa-cfc-status" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px;min-width:130px">
              <option value="">All Status</option>
              <option value="On Plan"${statusFilter === "On Plan" ? " selected" : ""}>On Plan</option>
              <option value="Wrong Plan"${statusFilter === "Wrong Plan" ? " selected" : ""}>Wrong Plan</option>
              <option value="AL"${statusFilter === "AL" ? " selected" : ""}>AL</option>
              <option value="No Check-In"${statusFilter === "No Check-In" ? " selected" : ""}>No Check-In</option>
            </select>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;flex:1;min-width:220px">
            <label style="font-size:11px;font-weight:600;color:#64748b">Search ID / Sale / Commune</label>
            <input id="sa-cfc-q" type="search" value="${esc(searchQ)}" placeholder="Employee ID, Sale Name, Dealer, Commune…" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px" />
          </div>
          <button id="sa-cfc-clear" type="button" style="padding:7px 14px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;color:#334155;font-weight:600;cursor:pointer;font-size:12.5px">↻ Clear</button>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin-bottom:14px">
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:12px">
            <div style="width:36px;height:36px;border-radius:10px;background:#f1f5f9;display:flex;align-items:center;justify-content:center;font-size:16px">👥</div>
            <div><div style="font-size:11px;color:#64748b">Total SA Critical (${esc(fmtDisplayDate(selectedDate))})</div><div style="font-size:20px;font-weight:800;color:#0f172a">${totalRoster}</div></div>
          </div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:12px">
            <div style="width:36px;height:36px;border-radius:10px;background:#dcfce7;display:flex;align-items:center;justify-content:center;font-size:16px;color:#15803d">✓</div>
            <div><div style="font-size:11px;color:#64748b">On Plan in 516 (${onPlanPct}%)</div><div style="font-size:20px;font-weight:800;color:#15803d">${onPlanCount}</div></div>
          </div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:12px">
            <div style="width:36px;height:36px;border-radius:10px;background:#fee2e2;display:flex;align-items:center;justify-content:center;font-size:16px;color:#dc2626">!</div>
            <div><div style="font-size:11px;color:#64748b">Wrong Plan (Outside 516)</div><div style="font-size:20px;font-weight:800;color:#dc2626">${wrongPlanCount}</div></div>
          </div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:12px">
            <div style="width:36px;height:36px;border-radius:10px;background:#fef3c7;display:flex;align-items:center;justify-content:center;font-size:16px;color:#d97706">📅</div>
            <div><div style="font-size:11px;color:#64748b">Annual Leave (AL)</div><div style="font-size:20px;font-weight:800;color:#d97706">${alCount}</div></div>
          </div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:12px">
            <div style="width:36px;height:36px;border-radius:10px;background:#f1f5f9;display:flex;align-items:center;justify-content:center;font-size:16px;color:#64748b">👤</div>
            <div><div style="font-size:11px;color:#64748b">No Check-In</div><div style="font-size:20px;font-weight:800;color:#0f172a">${noCheckInCount}</div></div>
          </div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;display:flex;align-items:center;gap:12px">
            <div style="width:36px;height:36px;border-radius:10px;background:#dcfce7;display:flex;align-items:center;justify-content:center;font-size:16px;color:#047857">📍</div>
            <div><div style="font-size:11px;color:#64748b">Total Outlet Visit</div><div style="font-size:20px;font-weight:800;color:#0f172a">${totalOutletVisit}</div></div>
          </div>
        </div>

        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:auto;max-height:70vh">${tableHtml}</div>`;

      page.querySelector("#sa-cfc-tab-d").onclick = () => { activeTab = "detail"; draw(); };
      page.querySelector("#sa-cfc-tab-r").onclick = () => { activeTab = "region"; draw(); };
      page.querySelector("#sa-cfc-refresh").onclick = () => loadDay(true);
      page.querySelector("#sa-cfc-date").onchange = (ev) => { selectedDate = ev.target.value || todayICT(); loadDay(false); };
      page.querySelector("#sa-cfc-reg").onchange = (ev) => { regionFilter = ev.target.value; dealerFilter = ""; draw(); };
      page.querySelector("#sa-cfc-dlr").onchange = (ev) => { dealerFilter = ev.target.value; draw(); };
      page.querySelector("#sa-cfc-status").onchange = (ev) => { statusFilter = ev.target.value; draw(); };
      page.querySelector("#sa-cfc-q").oninput = (ev) => { searchQ = ev.target.value; draw(); };
      page.querySelector("#sa-cfc-clear").onclick = () => { regionFilter = ""; dealerFilter = ""; statusFilter = ""; searchQ = ""; draw(); };
      page.querySelector("#sa-cfc-export").onclick = () => {
        const stStyle = (st) => (st === "On Plan" ? "sOn" : st === "Wrong Plan" ? "sWrong" : st === "AL" ? "sAl" : "sNo");
        const detailXml = filtered.map((r) => `
          <Row>
            <Cell ss:StyleID="sCell"><Data ss:Type="String">${xmlEsc(r.region)}</Data></Cell>
            <Cell ss:StyleID="sCell"><Data ss:Type="String">${xmlEsc(r.dealer)}</Data></Cell>
            <Cell ss:StyleID="sCell"><Data ss:Type="String">${xmlEsc(r.emp_id)}</Data></Cell>
            <Cell ss:StyleID="sCell"><Data ss:Type="String">${xmlEsc(r.name)}</Data></Cell>
            <Cell ss:StyleID="sNum"><Data ss:Type="Number">${r.outletVisit}</Data></Cell>
            <Cell ss:StyleID="sNumOn"><Data ss:Type="Number">${r.onPlanVisits}</Data></Cell>
            <Cell ss:StyleID="sNumWr"><Data ss:Type="Number">${r.wrongPlanVisits}</Data></Cell>
            <Cell ss:StyleID="sCenter"><Data ss:Type="String">${xmlEsc(r.firstTime)}</Data></Cell>
            <Cell ss:StyleID="sCell"><Data ss:Type="String">${xmlEsc(r.firstCommune)}</Data></Cell>
            <Cell ss:StyleID="${stStyle(r.status)}"><Data ss:Type="String">${xmlEsc(r.status)}</Data></Cell>
            <Cell ss:StyleID="sCell"><Data ss:Type="String">${xmlEsc(r.reason)}</Data></Cell>
          </Row>`).join("");
        const regXml = regRows.map((g) => {
          const pct = g.checkedIn > 0 ? ((g.onPlan / g.checkedIn) * 100).toFixed(1) + "%" : "0.0%";
          return `<Row>
            <Cell ss:StyleID="sCell"><Data ss:Type="String">${xmlEsc(g.region)}</Data></Cell>
            <Cell ss:StyleID="sNum"><Data ss:Type="Number">${g.total}</Data></Cell>
            <Cell ss:StyleID="sNum"><Data ss:Type="Number">${g.checkedIn}</Data></Cell>
            <Cell ss:StyleID="sNumOn"><Data ss:Type="Number">${g.onPlan}</Data></Cell>
            <Cell ss:StyleID="sNumWr"><Data ss:Type="Number">${g.wrongPlan}</Data></Cell>
            <Cell ss:StyleID="sNum"><Data ss:Type="Number">${g.al}</Data></Cell>
            <Cell ss:StyleID="sNum"><Data ss:Type="Number">${g.noCheckIn}</Data></Cell>
            <Cell ss:StyleID="sCenter"><Data ss:Type="String">${pct}</Data></Cell>
            <Cell ss:StyleID="sNum"><Data ss:Type="Number">${g.visits}</Data></Cell>
          </Row>`;
        }).join("");
        const grandPct = checkedInTotal > 0 ? ((onPlanCount / checkedInTotal) * 100).toFixed(1) + "%" : "0.0%";
        const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="sHdr"><Interior ss:Color="#0F5C43" ss:Pattern="Solid"/><Font ss:Bold="1" ss:Color="#FFFFFF"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>
    <Style ss:ID="sCell"><Alignment ss:Vertical="Center"/></Style>
    <Style ss:ID="sCenter"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>
    <Style ss:ID="sNum"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Font ss:Bold="1"/></Style>
    <Style ss:ID="sNumOn"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Font ss:Bold="1" ss:Color="#047857"/></Style>
    <Style ss:ID="sNumWr"><Alignment ss:Horizontal="Center" ss:Vertical="Center"/><Font ss:Bold="1" ss:Color="#DC2626"/></Style>
    <Style ss:ID="sOn"><Interior ss:Color="#DCFCE7" ss:Pattern="Solid"/><Font ss:Bold="1" ss:Color="#15803D"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>
    <Style ss:ID="sWrong"><Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/><Font ss:Bold="1" ss:Color="#B91C1C"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>
    <Style ss:ID="sAl"><Interior ss:Color="#FEF3C7" ss:Pattern="Solid"/><Font ss:Bold="1" ss:Color="#B45309"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>
    <Style ss:ID="sNo"><Interior ss:Color="#F1F5F9" ss:Pattern="Solid"/><Font ss:Color="#64748B"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>
    <Style ss:ID="sGrand"><Interior ss:Color="#ECFDF5" ss:Pattern="Solid"/><Font ss:Bold="1" ss:Color="#065F46"/><Alignment ss:Horizontal="Center" ss:Vertical="Center"/></Style>
  </Styles>
  <Worksheet ss:Name="Commune Detail">
    <Table>
      <Row>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Region</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Dealer</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Employees ID</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Sale Name</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Outlet Visit</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">On Plan</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Wrong Plan</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">First Time Check In</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Commune First Check</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Status</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Reason</Data></Cell>
      </Row>
      ${detailXml}
    </Table>
  </Worksheet>
  <Worksheet ss:Name="Summary by Region">
    <Table>
      <Row>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Region</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Total SA Critical</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">SA Checked In</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">On Plan (516)</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Wrong Plan</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">AL</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">No Check-In</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">On Plan %</Data></Cell>
        <Cell ss:StyleID="sHdr"><Data ss:Type="String">Total Outlet Visit</Data></Cell>
      </Row>
      ${regXml}
      <Row>
        <Cell ss:StyleID="sGrand"><Data ss:Type="String">Grand Total</Data></Cell>
        <Cell ss:StyleID="sGrand"><Data ss:Type="Number">${totalRoster}</Data></Cell>
        <Cell ss:StyleID="sGrand"><Data ss:Type="Number">${checkedInTotal}</Data></Cell>
        <Cell ss:StyleID="sGrand"><Data ss:Type="Number">${onPlanCount}</Data></Cell>
        <Cell ss:StyleID="sGrand"><Data ss:Type="Number">${wrongPlanCount}</Data></Cell>
        <Cell ss:StyleID="sGrand"><Data ss:Type="Number">${alCount}</Data></Cell>
        <Cell ss:StyleID="sGrand"><Data ss:Type="Number">${noCheckInCount}</Data></Cell>
        <Cell ss:StyleID="sGrand"><Data ss:Type="String">${grandPct}</Data></Cell>
        <Cell ss:StyleID="sGrand"><Data ss:Type="Number">${totalOutletVisit}</Data></Cell>
      </Row>
    </Table>
  </Worksheet>
</Workbook>`;
        const blob = new Blob([workbook], { type: "application/vnd.ms-excel;charset=utf-8;" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `SA-Commune-First-Check-516-${selectedDate}.xls`;
        a.click();
      };
    }

    loadDay(false);
  }

  function renderCustomPage() {
    renderSidebarItems();
    const h = location.hash || "";
    if (h === "#plan-sa") {
      renderPlanSaPage();
    } else if (h === "#performance-commune") {
      renderPerformanceCommunePage();
    } else if (h === "#commune-first-check") {
      renderCommuneFirstCheckPage();
    } else if (h.startsWith("#controller/")) {
      const name = decodeURIComponent(h.slice("#controller/".length));
      renderControllerSubPage(name);
    } else {
      hideCustomPage();
    }
  }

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
    // LiveMap.vue now renders native SO-style Hide Filters / Hide Panel / Full Map / TV View controls.
    const old = document.getElementById("sa-map-toggles");
    if (old) old.remove();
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
