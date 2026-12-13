import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleCronScheduled, handleTelegramWebhook } from "../cloudflare-worker/telegram_bot.js";

// Exercise real SQLite writes with quota failures at the D1 binding boundary.
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE telegram_groups (group_id INTEGER PRIMARY KEY, group_name TEXT, is_active INTEGER, created_at TEXT, updated_at TEXT);
  CREATE TABLE sa_users (Id INTEGER PRIMARY KEY, telegram_user_id INTEGER, group_id INTEGER, Name TEXT, Username TEXT,
    group_name TEXT, region TEXT, dealer TEXT, is_from_list INTEGER, updated_at TEXT, lat REAL, lon REAL, Map_Link TEXT, last_pin_at TEXT);
  CREATE TABLE pin_history (id INTEGER PRIMARY KEY, sa_user_id INTEGER, telegram_user_id INTEGER, group_id INTEGER, group_name TEXT,
    name TEXT, username TEXT, lat REAL, lon REAL, map_link TEXT, pinned_at TEXT, event_at TEXT, outlet_name TEXT,
    reported_employee_id TEXT, telegram_update_id INTEGER, region TEXT, dealer TEXT, province TEXT, district TEXT, commune TEXT,
    geo_checked INTEGER, leg_km REAL, window_start TEXT, window_end TEXT);
  CREATE TABLE sale_photo_reports (id INTEGER PRIMARY KEY, sa_user_id INTEGER, telegram_user_id INTEGER, group_id INTEGER,
    group_name TEXT, name TEXT, username TEXT, caption TEXT, media_group_id TEXT, reply_lat REAL, reply_lon REAL,
    reply_map_link TEXT, telegram_message_id INTEGER, replied_message_id INTEGER, submitted_at TEXT, window_start TEXT, window_end TEXT);
  CREATE TABLE missing_sale_photo_alerts (id INTEGER PRIMARY KEY, telegram_user_id INTEGER, group_id INTEGER,
    missed_at TEXT, window_end TEXT, alert_message_id INTEGER, reason_text TEXT, reason_submitted_at TEXT, reason_message_id INTEGER);
  INSERT INTO sa_users VALUES (1, 10, -100, 'Fixture', 'FixtureSA', 'R1-SA-CA1', 'R1', 'CA1', 1, NULL, NULL, NULL, NULL, NULL);
  INSERT INTO missing_sale_photo_alerts (id, telegram_user_id, group_id, missed_at, window_end, alert_message_id)
    VALUES (1, 10, -100, '2026-12-13T08:20:00', '2026-12-13T08:20:00', 500);
`);

let blocked = false;
const db = {
  prepare(sql) {
    let params = [];
    const statement = {
      bind(...values) { params = values; return statement; },
      async first() {
        if (blocked) throw new Error("D1_ERROR: daily row write limit exceeded");
        return sqlite.prepare(sql).get(...params) ?? null;
      },
      async run() {
        if (blocked) throw new Error("D1_ERROR: daily row write limit exceeded");
        const result = sqlite.prepare(sql).run(...params);
        return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
      },
    };
    return statement;
  },
};

const store = new Map([["_d1_indexes_v4_done", "1"]]);
let kvBlocked = false;
let deleteBlocked = false;
const env = {
  TELEGRAM_BOT_TOKEN: "1234:fixture",
  TELEGRAM_WEBHOOK_SECRET: "fixture-secret",
  ASSETS_KV: {
    async get(key, type) {
      const value = store.get(key);
      return value == null ? null : type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) {
      if (kvBlocked) throw new Error("KV quota exceeded");
      store.set(key, value);
    },
    async delete(key) {
      if (deleteBlocked) throw new Error("KV delete failed");
      store.delete(key);
    },
    async list({ prefix, limit }) {
      return { keys: [...store.keys()].filter(key => key.startsWith(prefix)).sort().slice(0, limit).map(name => ({ name })) };
    },
  },
};
const pending = () => [...store.keys()].filter(key => key.startsWith("_d1_q:"));
const actualDate = Date;
globalThis.Date = class extends actualDate {
  constructor(...args) { super(...(args.length ? args : ["2026-12-13T03:07:00Z"])); }
  static now() { return actualDate.parse("2026-12-13T03:07:00Z"); }
};
globalThis.fetch = async () => Response.json({ ok: true, result: {} });

async function deliver(id, extra, secret = env.TELEGRAM_WEBHOOK_SECRET) {
  return handleTelegramWebhook(new Request("https://fixture.invalid/telegram/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify({
      update_id: id,
      message: { message_id: id, date: actualDate.parse("2026-12-13T01:22:00Z") / 1000,
        chat: { id: -100, title: "R1-SA-CA1" }, from: { id: 10, first_name: "Fixture", username: "FixtureSA" }, ...extra },
    }),
  }), db, env);
}

blocked = true;
const pin = { location: { latitude: 11.55, longitude: 104.92 } };
assert.equal((await deliver(100, pin)).status, 200);
assert.equal(pending().length, 1);
await handleCronScheduled(db, env);
assert.equal(pending().length, 1, "D1 outage must retain the queued item");
blocked = false;
deleteBlocked = true;
await handleCronScheduled(db, env);
assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM pin_history").get().c, 1);
assert.equal(pending().length, 1, "Failed acknowledgement must retain the record");
deleteBlocked = false;
await handleCronScheduled(db, env);
assert.equal(pending().length, 0);
assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM pin_history").get().c, 1, "Replay must avoid duplicate pins");

blocked = true;
kvBlocked = true;
assert.equal((await deliver(101, pin)).status, 503, "A failed backup must request Telegram redelivery");
kvBlocked = false;
assert.equal((await deliver(101, pin)).status, 200);
assert.equal(pending().length, 1, "The failed pin must remain eligible for redelivery");
blocked = false;
await handleCronScheduled(db, env);
assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM pin_history").get().c, 2);

blocked = true;
assert.equal((await deliver(102, { photo: [{ file_id: "fixture-photo" }], caption: "Outlet: Fixture\nDealer: CA1\nID: E1" })).status, 200);
assert.equal(pending().length, 1);
blocked = false;
await handleCronScheduled(db, env);
assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM sale_photo_reports").get().c, 1);

blocked = true;
const reason = { text: "Truck broke down", reply_to_message: {
  message_id: 500, date: actualDate.parse("2026-12-13T01:20:00Z") / 1000,
  text: "⏰ Missing Sale Photo / GPS (08:00 - 08:20)", from: { id: 1234, is_bot: true },
} };
assert.equal((await deliver(103, reason)).status, 200);
assert.ok(pending()[0].startsWith("_d1_q:update:"));
const queuedReason = store.get(pending()[0]);
blocked = false;
await handleCronScheduled(db, env);
assert.equal(sqlite.prepare("SELECT reason_text FROM missing_sale_photo_alerts").get().reason_text, "Truck broke down");
assert.equal(pending().length, 0);
store.set("_d1_q:update:103", queuedReason);
await handleCronScheduled(db, env);
assert.equal(pending().length, 0, "Repeated reason delivery must complete safely");
assert.equal((await deliver(104, reason, "wrong-secret")).status, 403);
assert.equal(pending().length, 0, "Unauthenticated input must never enter the recovery queue");

sqlite.close();
globalThis.Date = actualDate;
console.log("CLOUDFLARE_RECOVERY_OK: quota outage, KV failure, redelivery, pins, reports, reasons and duplicate replay.");
