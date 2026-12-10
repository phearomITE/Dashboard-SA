// cloudflare-worker/api_auth.js
// Email + 6-digit Verification Code Sign-In & Telegram Approve_View_Page Inline Approval (100% KV, 0 D1 reads).

import { formatLocalISO, jsonResponse } from "./helpers.js";

export const CONTROLLER_SCOPES = [
  { code: "ALL", label: "Allow All Pages (Admin)", scope: "ALL" },
  { code: "C1", label: "All Pages + Sovannry ON (R1)", scope: "Sovannry ON" },
  { code: "C2", label: "All Pages + Nop Rathchantha (R2)", scope: "Nop Rathchantha" },
  { code: "C3", label: "All Pages + SAMNANG-CE(R3) (R3)", scope: "SAMNANG-CE(R3)" },
  { code: "C4", label: "All Pages + Noeum Makly CE (R4)", scope: "Noeum Makly CE (R4)" },
  { code: "C5", label: "All Pages + CHAN Sela (R5, R8)", scope: "CHAN Sela" },
  { code: "C6", label: "All Pages + HOUTH Maneth (R6, R7)", scope: "HOUTH Maneth" },
];

async function tgApi(env, method, payload) {
  if (!env?.TELEGRAM_BOT_TOKEN) return null;
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return r.json().catch(() => null);
}

function buildApprovalKeyboard(rid, activeCode = "") {
  const rows = CONTROLLER_SCOPES.map((item) => [
    {
      text: `${activeCode === item.code ? "• " : ""}✅ ${item.label}`,
      callback_data: `apv|${rid}|${item.code}`,
    },
  ]);
  rows.push([
    {
      text: `${activeCode === "DENY" ? "• " : ""}❌ Deny / Revoke Access`,
      callback_data: `apv|${rid}|DENY`,
    },
  ]);
  return { inline_keyboard: rows };
}

function randomHex(len = 16) {
  const arr = new Uint8Array(Math.ceil(len / 2));
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, len);
}

function normEmail(raw) {
  return String(raw || "").trim().toLowerCase();
}

const MEM_PERM = new Map();
let AUTH_TABLE_READY = false;

async function ensureAuthTable(db) {
  if (!db || AUTH_TABLE_READY) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS dashboard_auth_perms (
         email TEXT PRIMARY KEY,
         status TEXT NOT NULL,
         code TEXT,
         scope TEXT,
         label TEXT,
         updated_by TEXT,
         updated_at TEXT
       )`
    )
    .run()
    .catch(() => {});
  AUTH_TABLE_READY = true;
}

async function readPerm(db, env, email) {
  if (db) {
    await ensureAuthTable(db);
    const row = await db
      .prepare(`SELECT status, code, scope, label, updated_by, updated_at FROM dashboard_auth_perms WHERE email = ? LIMIT 1`)
      .bind(email)
      .first()
      .catch(() => null);
    if (row) return row;
  }
  const mem = MEM_PERM.get(email);
  if (mem) return mem;
  return (await env?.ASSETS_KV?.get(`_auth_perm:${email}`, "json").catch(() => null)) || null;
}

async function writePerm(db, env, email, perm) {
  MEM_PERM.set(email, perm);
  if (db) {
    await ensureAuthTable(db);
    await db
      .prepare(
        `INSERT OR REPLACE INTO dashboard_auth_perms (email, status, code, scope, label, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(email, perm.status, perm.code || "", perm.scope || "", perm.label || "", perm.updated_by || "", perm.updated_at || "")
      .run()
      .catch(() => {});
  }
  if (env?.ASSETS_KV) {
    await env.ASSETS_KV.put(`_auth_perm:${email}`, JSON.stringify(perm), { expirationTtl: 86400 * 365 }).catch(() => {});
  }
}

export async function handleAuthRoutes(request, url, db, env) {
  const path = url.pathname;
  const method = request.method;
  if (!env?.ASSETS_KV) return jsonResponse({ ok: false, error: "KV unavailable" }, 503);

  // 1. Direct Email Sign-In (no 6-digit code) -> creates session & sends Telegram Approve_View_Page buttons if not yet approved
  if ((path === "/api/auth/signin" || path === "/api/auth/request-code") && method === "POST") {
    const body = await request.json().catch(() => ({}));
    const email = normEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return jsonResponse({ ok: false, error: "Please enter a valid email address." }, 400);
    }

    const nowIso = formatLocalISO();
    const token = randomHex(32);
    const existingPerm = await readPerm(db, env, email);
    await env.ASSETS_KV.put(`_auth_sess:${token}`, JSON.stringify({ email, created_at: nowIso }), { expirationTtl: 86400 * 30 });

    // Send Telegram approval card if pending (or if user explicitly requests approval)
    if (!existingPerm || existingPerm.status !== "approved") {
      const rid = randomHex(10);
      await env.ASSETS_KV.put(`_auth_req:${rid}`, email, { expirationTtl: 86400 * 30 });
      const target = (await env.ASSETS_KV.get("_approve_view_topic", "json").catch(() => null)) || {
        chat_id: -1004464440125,
        topic_id: null,
      };
      const statusLine = existingPerm?.status === "denied" ? `📌 ❌ Denied` : `📌 ⏳ Pending Approval`;
      const msgPayload = {
        chat_id: target.chat_id,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        text:
          `🔐 <b>Dashboard-SA Access Request</b>\n` +
          `📧 Email: <code>${email}</code>\n` +
          `${statusLine}\n\n` +
          `Tap any button below anytime to approve, change scope, or revoke access:`,
        reply_markup: buildApprovalKeyboard(rid, existingPerm?.code || ""),
      };
      if (target.topic_id) msgPayload.message_thread_id = target.topic_id;
      await tgApi(env, "sendMessage", msgPayload).catch(() => {});
    }

    return jsonResponse({
      ok: true,
      token,
      email,
      status: existingPerm?.status || "pending",
      scope: existingPerm?.scope || "",
      label: existingPerm?.label || "",
    });
  }

  // 2. Verify 6-digit code -> issue 30-day session token
  if (path === "/api/auth/verify-code" && method === "POST") {
    const body = await request.json().catch(() => ({}));
    const email = normEmail(body.email);
    const code = String(body.code || "").trim();
    if (!email || !/^\d{6}$/.test(code)) {
      return jsonResponse({ ok: false, error: "Enter your email and 6-digit verification code." }, 400);
    }
    const saved = await env.ASSETS_KV.get(`_auth_code:${email}`, "json").catch(() => null);
    if (!saved || String(saved.code) !== code) {
      return jsonResponse({ ok: false, error: "Invalid or expired verification code." }, 401);
    }

    const token = randomHex(32);
    const nowIso = formatLocalISO();
    await Promise.all([
      env.ASSETS_KV.put(`_auth_sess:${token}`, JSON.stringify({ email, created_at: nowIso }), { expirationTtl: 86400 * 30 }),
      env.ASSETS_KV.delete(`_auth_code:${email}`).catch(() => {}),
    ]);
    const perm = (await readPerm(db, env, email)) || { status: "pending", scope: "" };
    return jsonResponse({
      ok: true,
      token,
      email,
      status: perm.status || "pending",
      scope: perm.scope || "",
      label: perm.label || "",
    });
  }

  // 3. Check current session + live approval status
  if (path === "/api/auth/me" && method === "GET") {
    const token = request.headers.get("X-Auth-Token") || url.searchParams.get("token") || "";
    if (!token) return jsonResponse({ authenticated: false, status: "signed_out" });
    const sess = await env.ASSETS_KV.get(`_auth_sess:${token}`, "json").catch(() => null);
    if (!sess?.email) return jsonResponse({ authenticated: false, status: "signed_out" });
    const perm = (await readPerm(db, env, sess.email)) || { status: "pending", scope: "" };
    return jsonResponse({
      authenticated: true,
      email: sess.email,
      status: perm.status || "pending",
      scope: perm.scope || "",
      label: perm.label || "",
      updated_by: perm.updated_by || "",
    });
  }

  // 4. Logout
  if (path === "/api/auth/logout" && method === "POST") {
    const token = request.headers.get("X-Auth-Token") || "";
    if (token) await env.ASSETS_KV.delete(`_auth_sess:${token}`).catch(() => {});
    return jsonResponse({ ok: true });
  }

  return null;
}

export async function handleApproveCallback(cb, db, env) {
  const data = String(cb?.data || "");
  if (!data.startsWith("apv|")) return false;
  const parts = data.split("|");
  const rid = parts[1];
  const action = parts[2];
  if (!rid || !action || !env?.ASSETS_KV) return true;

  const email = await env.ASSETS_KV.get(`_auth_req:${rid}`).catch(() => null);
  if (!email) {
    await tgApi(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Request expired.", show_alert: true });
    return true;
  }

  const actor = [cb.from?.first_name, cb.from?.last_name].filter(Boolean).join(" ").trim() || cb.from?.username || String(cb.from?.id || "Admin");
  const nowIso = formatLocalISO();
  let perm;
  let statusText;
  if (action === "DENY") {
    perm = { status: "denied", code: "DENY", scope: "", label: "Denied / Revoked", updated_by: actor, updated_at: nowIso };
    statusText = `📌 ❌ Denied / Revoked Access`;
  } else {
    const spec = CONTROLLER_SCOPES.find((s) => s.code === action) || CONTROLLER_SCOPES[0];
    perm = { status: "approved", code: spec.code, scope: spec.scope, label: spec.label, updated_by: actor, updated_at: nowIso };
    statusText = `📌 ✅ Allowed — ${spec.label}`;
  }

  await writePerm(db, env, email, perm);

  // Edit Telegram message in Approve_View_Page to show live updated status + bullet checkmark
  if (cb.message?.chat?.id && cb.message?.message_id) {
    await tgApi(env, "editMessageText", {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      text:
        `🔐 <b>Dashboard-SA Access Updated</b>\n` +
        `📧 Email: <code>${email}</code>\n` +
        `👤 Updated by: <b>${actor.replace(/[<>&]/g, " ")}</b>\n` +
        `${statusText}\n\n` +
        `Tap any button below anytime to change or revoke access:`,
      reply_markup: buildApprovalKeyboard(rid, perm.code),
    }).catch(() => {});
  }

  await tgApi(env, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: action === "DENY" ? `Revoked access for ${email}` : `Approved: ${perm.label}`,
  }).catch(() => {});
  return true;
}
