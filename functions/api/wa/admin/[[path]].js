/* Admin API of the WhatsApp Manager. Protected by Cloudflare Access (WA_ACCESS_AUD), fail-closed.
   Every POST also requires a same-origin request (CSRF). Nothing here ever publishes:
   publishing is done by n8n, only for approved posts, through /api/wa/n8n/*. */
import { requireWaAccess } from "../../../_access.js";
import {
  json, readJson, getSettings, setSetting, event, sanitizeStyle, calendarGuard, prepareDay, israelDay, addDays, validDay,
  SLOTS, FONTS, MAX_TEXT, GRACE_MIN, sha256Hex, b64ToBytes, imageInfo, approvalProblems, telegramApi,
} from "../../../_wa.js";
import { hayomyomSource } from "../_hayomyom.js";

const EDITABLE = ["draft", "approved", "failed", "expired", "blocked", "cancelled"];
const MAX_IMAGE = 1_500_000;

export async function onRequest({ request, env, params }) {
  const who = {};
  const denied = await requireWaAccess(request, env, who);
  if (denied) return denied;
  if (!env.DB) return json({ error: "no-db" }, 503);
  const url = new URL(request.url), method = request.method, path = params.path || [], route = path.join("/");
  if (method !== "GET") {
    const origin = request.headers.get("origin"), site = request.headers.get("sec-fetch-site");
    if (origin !== url.origin || (site && site !== "same-origin")) return json({ error: "csrf" }, 403);
  }
  try {
    if (method === "GET" && route === "state") return await state(env, url);
    if (method === "GET" && route === "history") return await history(env, url);
    if (method === "GET" && route === "telegram/setup") return await telegramSetup(env, url);
    if (method === "POST" && route === "settings") return await saveSettings(env, await readJson(request));
    if (method === "POST" && route === "prepare") {
      const b = (await readJson(request)) || {};
      if (!validDay(b.day)) return json({ error: "bad-day" }, 400);
      return json(await prepareDay(env, b.day, { regenerate: !!b.regenerate, hayomyom: hayomyomSource }));
    }
    if (method === "POST" && route === "asset") return await uploadAsset(env, await readJson(request, MAX_IMAGE * 1.4 + 2000));
    if (method === "GET" && path[0] === "asset" && /^\d+$/.test(path[1] || "")) return await getBlob(env, "SELECT mime, data FROM wa_assets WHERE id = ?1", +path[1]);
    if (method === "GET" && path[0] === "media" && /^\d+$/.test(path[1] || "")) return await getBlob(env, "SELECT mime, data FROM wa_media WHERE post_id = ?1", +path[1]);
    if (method === "POST" && path[0] === "legacy" && path[1]) return await legacyAction(env, decodeURIComponent(path[1]), await readJson(request), who);
    if (path[0] === "post" && /^\d+$/.test(path[1] || "") && method === "POST") {
      const id = +path[1], action = path[2] || "save";
      const body = await readJson(request, action === "approve" ? MAX_IMAGE * 1.4 + 20000 : 64000);
      const p = await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(id).first();
      if (!p) return json({ error: "not-found" }, 404);
      if (action === "save") return await save(env, p, body);
      if (action === "approve") return await approve(env, p, body, who);
      if (action === "cancel") return await transition(env, p, ["draft", "approved", "manual_due", "failed", "blocked"], "cancelled", "בוטל ידנית", who);
      if (action === "reopen") return await reopen(env, p, who);
      if (action === "manual-done") return await manualDone(env, p, who);
      if (action === "confirm-unknown") return await confirmUnknown(env, p, body, who);
    }
    return json({ error: "not-found" }, 404);
  } catch (e) {
    await event(env, { kind: "server", level: "error", detail: "admin/" + route + ": " + (e && e.message) }).run().catch(() => {});
    return json({ error: "server-error", detail: String(e && e.message || e).slice(0, 300) }, 500);
  }
}

const publicPost = p => ({ ...p, style: safeParse(p.style), claim_token: undefined, label: SLOTS[p.slot]?.label, size: SLOTS[p.slot] && { w: SLOTS[p.slot].w, h: SLOTS[p.slot].h } });
const safeParse = s => { try { return JSON.parse(s); } catch { return {}; } };

async function state(env, url) {
  const day = validDay(url.searchParams.get("day")) ? url.searchParams.get("day") : israelDay();
  const [settings, posts, caps, legacy, media, assets] = await Promise.all([
    getSettings(env),
    env.DB.prepare("SELECT * FROM wa_posts WHERE day = ?1 ORDER BY scheduled_at, slot").bind(day).all(),
    env.DB.prepare("SELECT key, value, checked FROM wa_capabilities").all(),
    env.DB.prepare("SELECT * FROM wa_legacy_triggers ORDER BY active DESC, name").all(),
    env.DB.prepare("SELECT post_id, version, width, height, created FROM wa_media WHERE post_id IN (SELECT id FROM wa_posts WHERE day = ?1)").bind(day).all(),
    env.DB.prepare("SELECT id, name, created FROM wa_assets ORDER BY id DESC LIMIT 50").all(),
  ]);
  const guards = {};
  for (const slot of Object.keys(SLOTS)) guards[slot] = await calendarGuard(day, (posts.results || []).find(p => p.slot === slot)?.scheduled_at || `${day}T12:00:00Z`);
  const capabilities = {};
  for (const c of caps.results || []) { try { capabilities[c.key] = { value: JSON.parse(c.value), checked: c.checked }; } catch {} }
  const sentToday = await env.DB.prepare("SELECT slot FROM wa_send_ledger WHERE day = ?1").bind(day).all();
  return json({
    day, today: israelDay(), settings, fonts: FONTS, slots: SLOTS, maxText: MAX_TEXT, graceMinutes: GRACE_MIN,
    posts: (posts.results || []).map(publicPost), media: media.results || [], guards,
    capabilities, legacy: legacy.results || [], assets: assets.results || [],
    ledger: (sentToday.results || []).map(r => r.slot),
    secrets: { n8n: String(env.WA_N8N_SECRET || "").length >= 32, media: String(env.WA_MEDIA_SECRET || "").length >= 32 },
  });
}

async function history(env, url) {
  const level = ["info", "warn", "error"].includes(url.searchParams.get("level")) ? url.searchParams.get("level") : null;
  const limit = Math.min(500, Math.max(10, Number(url.searchParams.get("limit")) || 150));
  const ev = level
    ? await env.DB.prepare("SELECT * FROM wa_events WHERE level = ?1 ORDER BY id DESC LIMIT ?2").bind(level, limit).all()
    : await env.DB.prepare("SELECT * FROM wa_events ORDER BY id DESC LIMIT ?1").bind(limit).all();
  const posts = await env.DB.prepare("SELECT id, day, slot, target, status, scheduled_at, sent_at, provider_message_id, last_error FROM wa_posts ORDER BY day DESC, scheduled_at DESC LIMIT 120").all();
  return json({ events: ev.results || [], posts: posts.results || [] });
}

async function saveSettings(env, b) {
  if (!b || typeof b !== "object") return json({ error: "bad-request" }, 400);
  const current = await getSettings(env), stmts = [], changes = [];
  if (b.enabled && typeof b.enabled === "object") {
    const en = { ...current.enabled };
    for (const k of Object.keys(SLOTS)) if (typeof b.enabled[k] === "boolean") en[k] = b.enabled[k];
    stmts.push(setSetting(env, "enabled", en)); changes.push("הפעלה: " + JSON.stringify(en));
  }
  if (b.channel_mode === "auto" || b.channel_mode === "manual") {
    if (b.channel_mode === "auto") {
      // Automatic channel posting only if n8n reported that the installed Evolution API supports channels.
      const cap = await env.DB.prepare("SELECT value FROM wa_capabilities WHERE key = 'newsletter_send'").first();
      if (!cap || JSON.parse(cap.value) !== "verified")
        return json({ error: "channel-auto-not-verified", message: "פרסום אוטומטי בערוץ לא אומת בגרסה המותקנת של Evolution API. הישארו במצב ידני מסייע." }, 409);
    }
    stmts.push(setSetting(env, "channel_mode", b.channel_mode)); changes.push("מצב ערוץ: " + b.channel_mode);
  }
  if (typeof b.channel_link === "string") {
    const link = b.channel_link.trim();
    if (link && !/^https:\/\/(whatsapp\.com\/channel\/|www\.whatsapp\.com\/channel\/)[A-Za-z0-9_-]+$/.test(link)) return json({ error: "bad-channel-link" }, 400);
    stmts.push(setSetting(env, "channel_link", link)); changes.push("קישור ערוץ");
  }
  if (b.default_style) { stmts.push(setSetting(env, "default_style", sanitizeStyle(b.default_style))); changes.push("עיצוב ברירת מחדל"); }
  if (!stmts.length) return json({ error: "nothing-to-save" }, 400);
  stmts.push(event(env, { kind: "settings", detail: changes.join(" · ") }));
  await env.DB.batch(stmts);
  return json({ ok: true, settings: await getSettings(env) });
}

async function save(env, p, b) {
  if (!b) return json({ error: "bad-request" }, 400);
  if (!EDITABLE.includes(p.status)) return json({ error: "locked", status: p.status }, 409);
  const text = typeof b.text === "string" ? b.text.replace(/\r\n/g, "\n").slice(0, MAX_TEXT) : p.text;
  const style = b.style ? JSON.stringify(sanitizeStyle(b.style)) : p.style;
  const source_ref = typeof b.source_ref === "string" ? b.source_ref.trim().slice(0, 300) || null : p.source_ref;
  const source_url = typeof b.source_url === "string" ? (/^https:\/\//.test(b.source_url.trim()) ? b.source_url.trim().slice(0, 500) : null) : p.source_url;
  // Any edit invalidates a previous approval: it must be validated again.
  const nextStatus = ["approved", "failed", "expired", "cancelled"].includes(p.status) && Date.parse(p.scheduled_at) > Date.now() ? "draft" : p.status;
  await env.DB.batch([
    env.DB.prepare(`UPDATE wa_posts SET text = ?2, style = ?3, source_ref = ?4, source_url = ?5, version = version + 1,
      status = ?6, approved_version = NULL, approved_at = NULL, approved_by = NULL, updated = datetime('now') WHERE id = ?1 AND version = ?7`)
      .bind(p.id, text, style, source_ref, source_url, nextStatus, p.version),
    env.DB.prepare("DELETE FROM wa_media WHERE post_id = ?1").bind(p.id),
    event(env, { post: p, kind: "edit", detail: p.status === "approved" ? "נערך — האישור בוטל, נדרש אישור מחדש" : "נשמר" }),
  ]);
  return json({ ok: true, post: publicPost(await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(p.id).first()) });
}

async function approve(env, p, b, who) {
  if (!b || b.version !== p.version) return json({ error: "stale-version", message: "הפרסום השתנה — רעננו לפני אישור" }, 409);
  if (p.status !== "draft") return json({ error: "not-draft", status: p.status }, 409);
  const problems = await approvalProblems(env, p);
  // Image rendered by the admin page from the exact version being approved.
  let bytes, info;
  try { bytes = b64ToBytes(b.image?.data || ""); info = imageInfo(bytes); } catch { info = null; }
  const size = SLOTS[p.slot];
  if (!info) problems.push("תמונה חסרה או לא תקינה");
  else if (info.width !== size.w || info.height !== size.h) problems.push(`גודל תמונה ${info.width}×${info.height}, נדרש ${size.w}×${size.h}`);
  if (bytes && bytes.length > MAX_IMAGE) problems.push("תמונה גדולה מדי");
  if (problems.length) return json({ error: "cannot-approve", problems }, 422);
  const r = await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO wa_media (post_id, version, mime, width, height, sha256, data) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(p.id, p.version, info.mime, info.width, info.height, await sha256Hex(bytes), bytes),
    env.DB.prepare("UPDATE wa_posts SET status = 'approved', approved_version = version, approved_at = datetime('now'), approved_by = ?2, last_error = NULL, updated = datetime('now') WHERE id = ?1 AND status = 'draft' AND version = ?3")
      .bind(p.id, who.email || "admin", p.version),
    event(env, { post: p, kind: "approve", detail: `אושר על ידי ${who.email || "admin"} (גרסה ${p.version})` }),
  ]);
  if (!r[1].meta?.changes) return json({ error: "race" }, 409);
  return json({ ok: true });
}

async function transition(env, p, from, to, detail, who) {
  if (!from.includes(p.status)) return json({ error: "bad-transition", status: p.status }, 409);
  const r = await env.DB.prepare("UPDATE wa_posts SET status = ?2, approved_version = NULL, updated = datetime('now') WHERE id = ?1 AND status = ?3").bind(p.id, to, p.status).run();
  if (!r.meta?.changes) return json({ error: "race" }, 409);
  await event(env, { post: p, kind: to, detail: `${detail} (${who.email || "admin"})` }).run();
  return json({ ok: true });
}

async function reopen(env, p, who) {
  if (!["cancelled", "failed", "expired", "blocked"].includes(p.status)) return json({ error: "bad-transition", status: p.status }, 409);
  if (Date.parse(p.scheduled_at) <= Date.now()) return json({ error: "past", message: "מועד הפרסום עבר — לא ניתן לפתוח מחדש" }, 409);
  return transition(env, p, [p.status], "draft", "הוחזר לטיוטה", who);
}

async function manualDone(env, p, who) {
  if (p.target !== "channel" || !["manual_due", "approved"].includes(p.status)) return json({ error: "bad-transition", status: p.status }, 409);
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO wa_send_ledger (day, slot, post_id, claim_token) VALUES (?1, ?2, ?3, 'manual')").bind(p.day, p.slot, p.id),
      env.DB.prepare("UPDATE wa_posts SET status = 'manual_done', sent_at = datetime('now'), updated = datetime('now') WHERE id = ?1").bind(p.id),
      event(env, { post: p, kind: "manual_done", detail: `פורסם ידנית בערוץ (${who.email || "admin"})` }),
    ]);
  } catch { return json({ error: "duplicate", message: "כבר נרשם פרסום למשבצת זו היום" }, 409); }
  return json({ ok: true });
}

async function confirmUnknown(env, p, b, who) {
  if (p.status !== "unknown") return json({ error: "bad-transition", status: p.status }, 409);
  const published = !!(b && b.published);
  const stmts = [env.DB.prepare("UPDATE wa_posts SET status = ?2, updated = datetime('now') WHERE id = ?1").bind(p.id, published ? "sent" : "failed")];
  if (!published) stmts.push(env.DB.prepare("DELETE FROM wa_send_ledger WHERE day = ?1 AND slot = ?2 AND post_id = ?3").bind(p.day, p.slot, p.id));
  stmts.push(event(env, { post: p, kind: "verified", detail: (published ? "אומת: פורסם" : "אומת: לא פורסם") + ` (${who.email || "admin"})` }));
  await env.DB.batch(stmts);
  return json({ ok: true });
}

async function uploadAsset(env, b) {
  if (!b || typeof b.data !== "string") return json({ error: "bad-request" }, 400);
  let bytes; try { bytes = b64ToBytes(b.data); } catch { return json({ error: "bad-image" }, 400); }
  const info = imageInfo(bytes);
  if (!info) return json({ error: "bad-image", message: "JPEG או PNG בלבד" }, 400);
  if (bytes.length > MAX_IMAGE) return json({ error: "too-large", message: "עד 1.5MB" }, 413);
  const hash = await sha256Hex(bytes);
  const name = String(b.name || "image").replace(/[^\p{L}\p{N}._ -]/gu, "").slice(0, 80) || "image";
  await env.DB.prepare("INSERT OR IGNORE INTO wa_assets (name, mime, sha256, data) VALUES (?1, ?2, ?3, ?4)").bind(name, info.mime, hash, bytes).run();
  const row = await env.DB.prepare("SELECT id FROM wa_assets WHERE sha256 = ?1").bind(hash).first();
  return json({ ok: true, id: row.id });
}

async function getBlob(env, sql, id) {
  const row = await env.DB.prepare(sql).bind(id).first();
  if (!row) return json({ error: "not-found" }, 404);
  const body = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data);
  return new Response(body, { headers: { "content-type": row.mime, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}

async function legacyAction(env, id, b, who) {
  if (!b || !["deactivate_requested", "keep", "none"].includes(b.action)) return json({ error: "bad-request" }, 400);
  const r = await env.DB.prepare("UPDATE wa_legacy_triggers SET action = ?2, updated = datetime('now') WHERE id = ?1 AND action != 'deactivated'").bind(id, b.action).run();
  if (!r.meta?.changes) return json({ error: "not-found" }, 404);
  await event(env, { kind: "legacy", detail: `${id}: ${b.action} (${who.email || "admin"})` }).run();
  return json({ ok: true });
}

/* GET /api/wa/admin/telegram/setup — (re)points the bot's webhook to this site, for the ✅ / ❌ buttons. Idempotent. */
async function telegramSetup(env, url) {
  const missing = [];
  if (!/^\d+:[\w-]{20,}$/.test(String(env.TG_BOT_TOKEN || ""))) missing.push("TG_BOT_TOKEN");
  if (String(env.TG_WEBHOOK_SECRET || "").length < 32 || !/^[A-Za-z0-9_-]+$/.test(String(env.TG_WEBHOOK_SECRET || ""))) missing.push("TG_WEBHOOK_SECRET (32+ caractères A-Z a-z 0-9 _ -)");
  if (!/^\d+$/.test(String(env.TG_ADMIN_CHAT_ID || ""))) missing.push("TG_ADMIN_CHAT_ID");
  if (missing.length) return json({ ok: false, missing }, 503);
  const set = await telegramApi(env, "setWebhook", { url: url.origin + "/api/wa/telegram", secret_token: env.TG_WEBHOOK_SECRET,
    allowed_updates: ["callback_query"], drop_pending_updates: true });
  const info = await telegramApi(env, "getWebhookInfo", {});
  await event(env, { kind: "telegram", level: set.ok ? "info" : "error", detail: "setWebhook: " + (set.description || (set.ok ? "ok" : "error")) }).run();
  return json({ ok: !!set.ok, setWebhook: set.description || null, webhook: info.result ? { url: info.result.url, pending: info.result.pending_update_count, last_error: info.result.last_error_message || null } : null });
}
