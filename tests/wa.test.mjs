// End-to-end tests of the WhatsApp Manager functions against a real SQLite (node:sqlite) D1 shim.
// Run:  node --test tests/
// No network: Hebcal, Sefaria, ChassidusHub and Cloudflare Access are mocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

/* ---------- D1 shim ---------- */
class Stmt {
  constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
  bind(...a) { this.args = a.map(v => v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v); return this; }
  exec() {
    const s = this.db.prepare(this.sql);
    if (/^\s*(SELECT|PRAGMA)|RETURNING/i.test(this.sql)) { const rows = s.all(...this.args); return { results: rows, meta: { changes: /RETURNING/i.test(this.sql) ? rows.length : 0 } }; }
    const r = s.run(...this.args); return { results: [], meta: { changes: Number(r.changes) } };
  }
  async all() { return this.exec(); }
  async run() { return this.exec(); }
  async first() { return this.exec().results[0] ?? null; }
}
function makeDB() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0006_whatsapp_manager.sql", import.meta.url), "utf8"));
  return {
    raw: db,
    prepare: sql => new Stmt(db, sql),
    async batch(stmts) {
      db.exec("BEGIN");
      try { const out = stmts.map(s => s.exec()); db.exec("COMMIT"); return out; }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
}

/* ---------- clock & network mocks ---------- */
let NOW = Date.parse("2026-11-30T18:00:00Z");
const realNow = Date.now; Date.now = () => NOW;
let hebcalDown = false;
const TG_CALLS = [];
const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "k1" };
const TEAM = "https://team.cloudflareaccess.com", AUD = "wa-aud";
const HEB = { "2026-12-01": [11, "י״א כסלו תשפ״ז"], "2026-12-02": [12, "י״ב כסלו תשפ״ז"], "2026-12-04": [14, "י״ד כסלו תשפ״ז"], "2026-12-05": [15, "ט״ו כסלו תשפ״ז"], "2026-12-06": [16, "ט״ז כסלו תשפ״ז"] };
globalThis.fetch = async function (input) {
  const url = new URL(typeof input === "string" ? input : input.url);
  const J = o => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
  if (url.href.startsWith(TEAM + "/cdn-cgi/access/certs")) return J({ keys: [jwk] });
  if (url.hostname === "www.hebcal.com" && url.pathname === "/converter") {
    const [hd, hebrew] = HEB[url.searchParams.get("date")] || [10, "י׳ כסלו תשפ״ז"]; return J({ hd, hm: "Kislev", hy: 5787, hebrew });
  }
  if (url.hostname === "www.hebcal.com" && url.pathname === "/hebcal") {
    if (hebcalDown) return new Response("down", { status: 503 });
    const end = url.searchParams.get("end"), items = [];
    if (end === "2026-12-04") items.push({ category: "candles", date: "2026-12-04T15:58:00+02:00" });
    if (end === "2026-12-05") items.push({ category: "havdalah", date: "2026-12-05T17:15:00+02:00" });
    if (end === "2026-12-06") items.push({ category: "holiday", date: "2026-12-06", yomtov: true, hebrew: "חג בדיקה" });
    return J({ items });
  }
  if (url.hostname === "www.sefaria.org" && url.pathname.startsWith("/api/v3/texts/")) return J({ heRef: "תניא, חלק ראשון; ליקוטי אמרים ב׳:א׳" });
  if (url.hostname === "www.sefaria.org") return J({ calendar_items: [
    { title: { en: "Parashat Hashavua" }, displayValue: { he: "וישלח" } },
    { title: { en: "Tanya Yomi" }, displayValue: { he: "י״א כסלו" }, ref: "Tanya, Part I; Likkutei Amarim 2:1" },
    { title: { en: "Daily Rambam (3 Chapters)" }, displayValue: { he: "הלכות דעות ג-ה" } }] });
  if (url.hostname === "api.chassidushub.org") return J({ hayomYom: [{
    data: { label: { he: "<h3>י״א כסלו</h3>" }, body: { profile: "chabad-library", versions: [{ language: "he", segments: [{ text: ["הנה פסקה מקורית מהיום יום שמשמשת לבדיקה בלבד."] }] }] } },
    bodySource: { url: "https://chabadlibrary.org/books/test", rights: "credit", credit: "ספריית ליובאוויטש" } }] });
  if (url.hostname === "api.telegram.org") { TG_CALLS.push({ method: url.pathname.split("/").pop(), body: JSON.parse(await new Response(input instanceof Request ? input.body : arguments[1].body).text()) }); return J({ ok: true, result: { url: "https://yombeyomo.com/api/wa/telegram", pending_update_count: 0 } }); }
  throw new Error("unexpected fetch " + url.href);
};
async function accessJwt(email = "samuel@example.com") {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(NOW / 1000);
  const head = b64({ alg: "RS256", kid: "k1" }), body = b64({ iss: TEAM, aud: [AUD], exp: now + 3600, iat: now, email });
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(head + "." + body));
  return head + "." + body + "." + Buffer.from(sig).toString("base64url");
}
const fakeJpeg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]).toString("base64");

/* ---------- harness ---------- */
const { onRequest: admin } = await import("../functions/api/wa/admin/[[path]].js");
const { onRequest: n8n } = await import("../functions/api/wa/n8n/[[path]].js");
const { onRequestGet: media } = await import("../functions/api/wa/media/[id].js");
const renderMod = await import("../functions/api/wa/media/render/[id].js");
const { onRequestGet: page } = await import("../functions/admin/whatsapp.js");
const W = await import("../functions/_wa.js");
const ORIGIN = "https://yombeyomo.com";
const SECRET = "n".repeat(40);
const env = { DB: makeDB(), ACCESS_TEAM_DOMAIN: TEAM, WA_ACCESS_AUD: AUD, WA_N8N_SECRET: SECRET, WA_MEDIA_SECRET: "m".repeat(40),
  TG_BOT_TOKEN: "123456:" + "A".repeat(30), TG_WEBHOOK_SECRET: "w".repeat(40), TG_ADMIN_CHAT_ID: "287755938" };
const { onRequestPost: tgHook } = await import("../functions/api/wa/telegram.js");
async function A(path, body, { method = body ? "POST" : "GET", jwt = true, origin = ORIGIN } = {}) {
  const headers = { "content-type": "application/json" };
  if (jwt) headers["cf-access-jwt-assertion"] = await accessJwt();
  if (method !== "GET" && origin) headers.origin = origin;
  const req = new Request(ORIGIN + "/api/wa/admin/" + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const res = await admin({ request: req, env, params: { path: path.split("?")[0].split("/") } });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function N(path, body, { auth = "Bearer " + SECRET } = {}) {
  const headers = { "content-type": "application/json" }; if (auth) headers.authorization = auth;
  const req = new Request(ORIGIN + "/api/wa/n8n/" + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
  const res = await n8n({ request: req, env, params: { path: path.split("?")[0].split("/") } });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const post = (day, slot) => env.DB.raw.prepare("SELECT * FROM wa_posts WHERE day = ? AND slot = ?").get(day, slot);
const enableAll = () => A("settings", { enabled: { channel_morning: true, status_morning: true, channel_evening: true } });
async function approve(day, slot) {
  const p = post(day, slot), size = W.SLOTS[slot];
  return A(`post/${p.id}/approve`, { version: p.version, image: { data: fakeJpeg(size.w, size.h) } });
}

/* ---------- tests ---------- */
test("timezone conversion handles Israel winter and summer time", () => {
  assert.equal(W.zonedToUtc("2026-12-01", "07:30"), "2026-12-01T05:30:00.000Z");
  assert.equal(W.zonedToUtc("2026-07-01", "07:30"), "2026-07-01T04:30:00.000Z");
  assert.equal(W.gematria(15), "ט״ו"); assert.equal(W.gematria(150), "ק״נ"); assert.equal(W.gematria(1), "א׳");
});

test("security: admin needs Access, POST needs same origin, n8n needs secret", async () => {
  assert.equal((await A("state", null, { jwt: false })).status, 403);
  assert.equal((await A("settings", { channel_link: "" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await N("due", null, { auth: null })).status, 401);
  assert.equal((await N("due", null, { auth: "Bearer wrong" })).status, 401);
  const noSecret = await n8n({ request: new Request(ORIGIN + "/api/wa/n8n/due", { headers: { authorization: "Bearer x" } }), env: { ...env, WA_N8N_SECRET: "" }, params: { path: ["due"] } });
  assert.equal(noSecret.status, 503);
  const pg = await page({ request: new Request(ORIGIN + "/admin/whatsapp"), env });
  assert.equal(pg.status, 403);
  const ok = await page({ request: new Request(ORIGIN + "/admin/whatsapp", { headers: { "cf-access-jwt-assertion": await accessJwt() } }), env });
  assert.equal(ok.status, 200);
  const csp = ok.headers.get("content-security-policy"), html = await ok.text();
  const nonce = csp.match(/nonce-([A-Za-z0-9]+)/)[1];
  assert.ok(html.includes(`nonce="${nonce}"`) && !html.includes("__NONCE__"));
  assert.ok(!/apikey|EVOLUTION_API_KEY/i.test(html), "no Evolution key in client");
});

test("drafts are built from sources, verbatim, everything disabled by default", async () => {
  const r = await A("prepare", { day: "2026-12-01" });
  assert.equal(r.status, 200); assert.deepEqual(r.body.created.sort(), ["channel_evening", "channel_morning", "status_morning"]);
  const m = post("2026-12-01", "channel_morning");
  assert.match(m.text, /פרשת וישלח, עלייה שלישית/); // Tuesday
  assert.match(m.text, /תהילים: פרקים ס׳–ס״ה/); // 11 Kislev → Psalms 60–65
  assert.match(m.text, /תניא: ליקוטי אמרים ב׳:א׳ ואילך/);
  assert.match(m.text, /https:\/\/yombeyomo\.com\/\?d=2026-12-01/);
  const e = post("2026-12-01", "channel_evening");
  assert.match(e.text, /הנה פסקה מקורית מהיום יום/);
  assert.match(e.source_ref, /ספריית ליובאוויטש/);
  const st = await A("state?day=2026-12-01");
  assert.equal(st.body.settings.enabled.channel_morning, false);
  assert.equal(st.body.settings.channel_mode, "manual");
  // Second prepare never duplicates
  const again = await A("prepare", { day: "2026-12-01" });
  assert.equal(again.body.created.length, 0);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM wa_posts WHERE day='2026-12-01'").get().n, 3);
});

test("approval: disabled type, wrong image size, missing source are refused", async () => {
  let r = await approve("2026-12-01", "channel_morning");
  assert.equal(r.status, 200, "approve works even if disabled (sending is what is gated)");
  await A(`post/${post("2026-12-01", "channel_morning").id}/save`, { text: post("2026-12-01", "channel_morning").text + "\nתוספת" });
  assert.equal(post("2026-12-01", "channel_morning").status, "draft", "edit cancels approval");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM wa_media").get().n, 0, "edit drops image");
  const s = post("2026-12-01", "status_morning");
  r = await A(`post/${s.id}/approve`, { version: s.version, image: { data: fakeJpeg(1080, 1080) } });
  assert.equal(r.status, 422); assert.match(r.body.problems.join(), /1080×1920/);
  const e = post("2026-12-01", "channel_evening");
  await A(`post/${e.id}/save`, { source_ref: "" });
  r = await approve("2026-12-01", "channel_evening");
  assert.equal(r.status, 422); assert.match(r.body.problems.join(), /מקור/);
  r = await A(`post/${e.id}/approve`, { version: 1, image: { data: fakeJpeg(1080, 1080) } });
  assert.equal(r.status, 409, "stale version refused");
});

test("channel auto mode is refused until Evolution capability is verified", async () => {
  let r = await A("settings", { channel_mode: "auto" });
  assert.equal(r.status, 409);
  await N("capabilities", { evolution_version: "2.3.7", newsletter_send: "unsupported", find_channels: "404" });
  r = await A("settings", { channel_mode: "auto" });
  assert.equal(r.status, 409);
});

test("morning send: status goes to n8n, channel becomes manual-assisted, no duplicates", async () => {
  await enableAll();
  for (const slot of ["channel_morning", "status_morning"]) assert.equal((await approve("2026-12-01", slot)).status, 200);
  NOW = Date.parse("2026-12-01T05:00:00Z"); // 07:00 Israel
  let d = await N("due"); assert.equal(d.body.send.length, 0);
  NOW = Date.parse("2026-12-01T05:31:00Z"); // 07:31
  d = await N("due");
  assert.equal(d.body.send.length, 1); assert.equal(d.body.send[0].slot, "status_morning");
  assert.equal(d.body.manual.length, 1); assert.equal(d.body.manual[0].slot, "channel_morning");
  assert.equal(post("2026-12-01", "channel_morning").status, "manual_due");
  // signed media works, tampered does not
  const mu = new URL(d.body.send[0].media_url);
  let mr = await media({ request: new Request(mu), env, params: { id: mu.pathname.split("/").pop() } });
  assert.equal(mr.status, 200); assert.equal(mr.headers.get("content-type"), "image/jpeg");
  mu.searchParams.set("sig", "0".repeat(64));
  mr = await media({ request: new Request(mu), env, params: { id: mu.pathname.split("/").pop() } });
  assert.equal(mr.status, 404);
  // claim once only
  const id = d.body.send[0].id;
  const c1 = await N("claim", { id }); assert.equal(c1.status, 200);
  const c2 = await N("claim", { id }); assert.equal(c2.status, 409);
  assert.equal((await N("result", { id, token: "bad", outcome: "sent" })).status, 409);
  assert.equal((await N("result", { id, token: c1.body.token, outcome: "sent", message_id: "BAE5" })).status, 200);
  assert.equal(post("2026-12-01", "status_morning").status, "sent");
  d = await N("due"); assert.equal(d.body.send.length, 0, "never re-sent");
  // manual reminder then mark done, twice refused
  await N("reminded", { id: post("2026-12-01", "channel_morning").id });
  d = await N("due"); assert.equal(d.body.manual.length, 0, "reminder sent once");
  assert.equal((await A(`post/${post("2026-12-01", "channel_morning").id}/manual-done`, {})).status, 200);
  assert.equal((await A(`post/${post("2026-12-01", "channel_morning").id}/manual-done`, {})).status, 409);
  // cannot reopen / edit a sent post
  assert.equal((await A(`post/${post("2026-12-01", "status_morning").id}/save`, { text: "x" })).status, 409);
  const ledger = env.DB.raw.prepare("SELECT slot FROM wa_send_ledger WHERE day='2026-12-01' ORDER BY slot").all().map(r => r.slot);
  assert.deepEqual(ledger, ["channel_morning", "status_morning"]);
});

test("ledger refuses a second send for the same slot even if the post row is reset", async () => {
  const p = post("2026-12-01", "status_morning");
  env.DB.raw.prepare("UPDATE wa_posts SET status='approved', approved_version=version WHERE id=?").run(p.id);
  const c = await N("claim", { id: p.id });
  assert.equal(c.status, 409); assert.equal(c.body.error, "duplicate");
  assert.equal(post("2026-12-01", "status_morning").status, "cancelled");
});

test("no answer from n8n → unknown, never retried; admin confirms", async () => {
  NOW = Date.parse("2026-12-01T10:00:00Z");
  await A("prepare", { day: "2026-12-02" });
  NOW = Date.parse("2026-12-01T20:00:00Z");
  assert.equal((await approve("2026-12-02", "status_morning")).status, 200);
  NOW = Date.parse("2026-12-02T05:30:30Z");
  const d = await N("due"); const id = d.body.send[0].id;
  assert.equal((await N("claim", { id })).status, 200);
  NOW += 16 * 60000;
  await N("due");
  assert.equal(post("2026-12-02", "status_morning").status, "unknown");
  assert.equal((await N("due")).body.send.length, 0);
  assert.equal((await A(`post/${id}/confirm-unknown`, { published: false })).status, 200);
  assert.equal(post("2026-12-02", "status_morning").status, "failed");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM wa_send_ledger WHERE day='2026-12-02'").get().n, 0);
});

test("evening post expires if never sent, and drafts expire unapproved", async () => {
  NOW = Date.parse("2026-12-02T17:30:00Z"); // 19:30 Israel, > 60 min after 18:00
  await N("due");
  assert.equal(post("2026-12-02", "channel_evening").status, "expired");
  assert.equal(post("2026-12-02", "channel_morning").status, "expired");
});

test("Shabbat, candle lighting, Yom Tov and missing calendar block publication", async () => {
  NOW = Date.parse("2026-12-02T20:00:00Z");
  await A("prepare", { day: "2026-12-04" }); // Friday
  assert.equal(post("2026-12-04", "channel_morning").status, "draft");
  assert.equal(post("2026-12-04", "channel_evening").status, "blocked");
  assert.match(post("2026-12-04", "channel_evening").last_error, /הדלקת נרות/);
  await A("prepare", { day: "2026-12-05" }); // Saturday
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM wa_posts WHERE day='2026-12-05' AND status='blocked'").get().n, 3);
  await A("prepare", { day: "2026-12-06" }); // mocked Yom Tov
  assert.match(post("2026-12-06", "status_morning").last_error, /יום טוב/);
  // approved on Friday morning, but Hebcal is down at send time → blocked (fail-closed)
  assert.equal((await approve("2026-12-04", "status_morning")).status, 200);
  hebcalDown = true;
  NOW = Date.parse("2026-12-04T05:31:00Z");
  const d = await N("due");
  assert.equal(d.body.send.length, 0);
  assert.equal(post("2026-12-04", "status_morning").status, "blocked");
  hebcalDown = false;
});

test("legacy triggers are only listed; deactivation needs an explicit admin request", async () => {
  await N("legacy", { workflows: [{ id: "17", name: "Old WhatsApp daily", active: true, detail: "Schedule 07:00 + HTTP evolution" }] });
  assert.equal((await N("legacy-actions")).body.actions.length, 0);
  assert.equal((await A("legacy/" + encodeURIComponent("n8n:17"), { action: "deactivate_requested" })).status, 200);
  const acts = (await N("legacy-actions")).body.actions;
  assert.equal(acts.length, 1); assert.equal(acts[0].workflowId, "17");
  await N("legacy-ack", { id: "17", ok: true });
  assert.equal(env.DB.raw.prepare("SELECT action FROM wa_legacy_triggers").get().action, "deactivated");
});

test("Telegram reminder: pending drafts, quiet on Shabbat until Havdalah, expired posts reported once", async () => {
  await enableAll();
  NOW = Date.parse("2026-12-07T18:00:00Z"); // Monday 20:00 Israel
  assert.equal((await N("prepare", {})).status, 200);
  let r = await N("pending?for=tomorrow");
  assert.equal(r.status, 200); assert.equal(r.body.day, "2026-12-08"); assert.equal(r.body.quiet, false);
  assert.deepEqual(r.body.items.map(i => i.slot).sort(), ["channel_evening", "channel_morning", "status_morning"]);
  const st = r.body.items.find(i => i.slot === "status_morning");
  assert.equal(st.approve_url, "https://yombeyomo.com/admin/whatsapp?day=2026-12-08&focus=status_morning");
  assert.equal(st.time, "07:30"); assert.ok(st.text.length > 0);
  assert.equal((await approve("2026-12-08", "status_morning")).status, 200);
  r = await N("pending?for=tomorrow");
  assert.ok(!r.body.items.some(i => i.slot === "status_morning"), "approved posts are not reminded");
  NOW = Date.parse("2026-12-08T05:00:00Z"); // 07:00 Israel, last reminder for today
  r = await N("pending?for=today");
  assert.equal(r.body.day, "2026-12-08");
  assert.deepEqual(r.body.items.map(i => i.slot).sort(), ["channel_evening", "channel_morning"]);
  NOW = Date.parse("2026-12-08T05:40:00Z"); // 07:40: the morning slot time has passed
  r = await N("pending?for=today");
  assert.deepEqual(r.body.items.map(i => i.slot), ["channel_evening"], "no reminder once the time has passed");
  // disabled types are never reminded
  await A("settings", { enabled: { channel_morning: false, status_morning: true, channel_evening: false } });
  NOW = Date.parse("2026-12-07T18:30:00Z");
  r = await N("pending?for=tomorrow");
  assert.deepEqual(r.body.items.map(i => i.slot), []);
  // Shabbat: quiet until Havdalah (mock 17:15 Israel), then reminders may go out
  NOW = Date.parse("2026-12-05T10:00:00Z");
  r = await N("pending?for=tomorrow"); assert.equal(r.body.quiet, true);
  NOW = Date.parse("2026-12-05T16:00:00Z"); // 18:00 Israel, after Havdalah
  r = await N("pending?for=tomorrow"); assert.equal(r.body.quiet, false);
  // calendar unreadable → quiet (fail-closed)
  hebcalDown = true; r = await N("pending?for=tomorrow"); assert.equal(r.body.quiet, true); hebcalDown = false;
  // an approved status not sent within the window expires and is reported once; disabled types are not reported
  await enableAll();
  await A("settings", { enabled: { channel_morning: false, status_morning: true, channel_evening: true } });
  NOW = Date.parse("2026-12-08T06:45:00Z"); // 08:45 Israel
  let d = await N("due");
  assert.deepEqual(d.body.expired.map(e => e.slot), ["status_morning"]);
  assert.equal(d.body.expired[0].label, "סטטוס · בוקר");
  assert.equal(post("2026-12-08", "channel_morning").status, "expired");
  d = await N("due"); assert.deepEqual(d.body.expired, [], "reported only once");
  await enableAll();
});

test("admin page supports the Telegram deep link (focus) without auto-approving", async () => {
  const html = readFileSync(new URL("../admin-src/whatsapp.html", import.meta.url), "utf8");
  assert.match(html, /params\.get\("focus"\)/);
  assert.match(html, /"data-slot": post\.slot/);
  const tail = html.slice(html.indexOf('params.get("focus")'));
  assert.ok(!/\/approve`/.test(tail), "the deep link never calls the approve API by itself");
});

test("Telegram approval: server-rendered image, approve / stale / cancel from the button", async () => {
  await enableAll();
  NOW = Date.parse("2026-12-08T18:00:00Z"); // Tuesday 20:00
  await N("prepare", {});
  const r = await N("pending?for=tomorrow");
  const st = r.body.items.find(i => i.slot === "status_morning");
  assert.ok(st.render_url && st.preview_url && Number.isInteger(st.version));
  // approve refused while no image exists for this version
  let a = await N("approve", { id: st.id, version: st.version });
  assert.equal(a.status, 422); assert.match(a.body.message, /Impossible/);
  // the render page: signed, serves the shared drawing code, refuses a tampered signature
  const ru = new URL(st.render_url), rid = ru.pathname.split("/").pop();
  let res = await renderMod.onRequestGet({ request: new Request(ru), env, params: { id: rid } });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /async function render\(canvas, post, style\)/); assert.match(html, /RENDER_ENV/);
  assert.match(res.headers.get("content-security-policy"), /script-src 'nonce-/);
  const bad = new URL(ru); bad.searchParams.set("sig", "0".repeat(64));
  assert.equal((await renderMod.onRequestGet({ request: new Request(bad), env, params: { id: rid } })).status, 404);
  // wrong size refused, right size stored
  const postImg = data => renderMod.onRequestPost({ request: new Request(ru, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: data }) }), env, params: { id: rid } });
  assert.equal((await postImg(fakeJpeg(1080, 1080))).status, 422);
  assert.equal((await postImg(fakeJpeg(1080, 1920))).status, 200);
  // the draft preview is now downloadable by Telegram with the signed URL
  const pu = new URL(st.preview_url);
  assert.equal((await media({ request: new Request(pu), env, params: { id: pu.pathname.split("/").pop() } })).status, 200);
  // stale version refused
  a = await N("approve", { id: st.id, version: st.version + 1 });
  assert.equal(a.status, 409); assert.equal(a.body.error, "stale-version");
  a = await N("approve", { id: st.id, version: st.version });
  assert.equal(a.status, 200); assert.equal(a.body.ok, true);
  const row = post("2026-12-09", "status_morning");
  assert.equal(row.status, "approved"); assert.equal(row.approved_by, "telegram");
  a = await N("approve", { id: st.id, version: st.version });
  assert.equal(a.status, 409); assert.equal(a.body.error, "not-draft");
  // render page refuses once no longer a draft
  assert.equal((await renderMod.onRequestGet({ request: new Request(ru), env, params: { id: rid } })).status, 404);
  // it is then sent at 07:31 like any approved post
  NOW = Date.parse("2026-12-09T05:31:00Z");
  const d = await N("due");
  assert.deepEqual(d.body.send.map(x => x.slot), ["status_morning"]);
  // cancel from Telegram
  NOW = Date.parse("2026-12-08T18:00:00Z");
  const ch = r.body.items.find(i => i.slot === "channel_morning");
  const c = await N("cancel", { id: ch.id, version: ch.version });
  assert.equal(c.status, 200); assert.equal(post("2026-12-09", "channel_morning").status, "cancelled");
  assert.equal((await N("cancel", { id: ch.id, version: ch.version })).status, 409);
});

test("Telegram webhook: secret, admin only, approve then buttons removed; setup", async () => {
  await enableAll();
  NOW = Date.parse("2026-12-14T18:00:00Z"); // Monday 20:00
  await N("prepare", {});
  const st = (await N("pending?for=tomorrow")).body.items.find(i => i.slot === "status_morning");
  const ru = new URL(st.render_url);
  await renderMod.onRequestPost({ request: new Request(ru, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: fakeJpeg(1080, 1920) }) }), env, params: { id: ru.pathname.split("/").pop() } });
  const hook = (update, secret = "w".repeat(40)) => tgHook({ request: new Request(ORIGIN + "/api/wa/telegram", { method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}) }, body: JSON.stringify(update) }), env });
  const cb = (from, data) => ({ callback_query: { id: "Q", data, from: { id: from }, message: { message_id: 9, chat: { id: from },
    reply_markup: { inline_keyboard: [[{ text: "✅", callback_data: data }], [{ text: "🔗", url: "https://yombeyomo.com/admin/whatsapp" }]] } } } });
  const data = `wa:a:${st.id}:${st.version}`;
  assert.equal((await hook(cb(287755938, data), null)).status, 403);
  assert.equal((await hook(cb(287755938, data), "x".repeat(40))).status, 403);
  TG_CALLS.length = 0;
  assert.equal((await hook(cb(111, data))).status, 200);
  assert.equal(post("2026-12-15", "status_morning").status, "draft", "a stranger cannot approve");
  assert.match(TG_CALLS[0].body.text, /Non autorisé/);
  TG_CALLS.length = 0;
  await hook(cb(287755938, data));
  assert.equal(post("2026-12-15", "status_morning").status, "approved");
  assert.deepEqual(TG_CALLS.map(c => c.method), ["answerCallbackQuery", "editMessageReplyMarkup", "sendMessage"]);
  assert.match(TG_CALLS[0].body.text, /Approuvé/);
  assert.deepEqual(TG_CALLS[1].body.reply_markup.inline_keyboard, [[{ text: "🔗", url: "https://yombeyomo.com/admin/whatsapp" }]]);
  TG_CALLS.length = 0;
  await hook(cb(287755938, data));
  assert.match(TG_CALLS[0].body.text, /Déjà traité/);
  // setup points the webhook to this site with the secret
  TG_CALLS.length = 0;
  const s = await A("telegram/setup");
  assert.equal(s.status, 200); assert.equal(s.body.ok, true);
  assert.equal(TG_CALLS[0].method, "setWebhook");
  assert.equal(TG_CALLS[0].body.url, "https://yombeyomo.com/api/wa/telegram");
  assert.equal(TG_CALLS[0].body.secret_token, "w".repeat(40));
});

test("history lists errors", async () => {
  const h = await A("history?level=error");
  assert.equal(h.status, 200);
  assert.ok(h.body.events.some(e => e.kind === "duplicate"));
  assert.ok(h.body.events.every(e => e.level === "error"));
});

test.after(() => { Date.now = realNow; });
