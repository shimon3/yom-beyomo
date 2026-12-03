/* n8n ↔ Worker API. Authenticated with Authorization: Bearer <WA_N8N_SECRET>.
   The Worker decides WHAT may be sent and WHEN; n8n only executes and reports back.

   GET  /api/wa/n8n/due            → posts to send now (+ manual reminders, + just-expired posts to notify), after every guard
   GET  /api/wa/n8n/pending?for=tomorrow|today → drafts still waiting for approval (Telegram reminder), with render + preview URLs
   POST /api/wa/n8n/approve        {id, version}       → approval from the admin's Telegram button (needs the server-rendered image)
   POST /api/wa/n8n/cancel         {id, version}       → cancellation from the admin's Telegram button
   POST /api/wa/n8n/claim          {id}                → atomic lock before calling Evolution API
   POST /api/wa/n8n/result         {id, token, outcome:"sent"|"not_sent"|"unknown", message_id?, error?}
   POST /api/wa/n8n/reminded       {id}                → manual-assisted reminder delivered to the admin
   POST /api/wa/n8n/prepare        {day?}              → create drafts (default: tomorrow)
   POST /api/wa/n8n/capabilities   {...}               → what the installed Evolution API really supports
   POST /api/wa/n8n/legacy         {workflows:[...]}   → older n8n automations that look WhatsApp-related
   GET  /api/wa/n8n/legacy-actions                      → deactivations the admin explicitly requested
   POST /api/wa/n8n/legacy-ack     {id, ok, error?}
*/
import {
  json, readJson, requireN8n, getSettings, event, calendarGuard, signedMediaUrl, signedRenderUrl, prepareDay, quietNow, approvalProblems,
  israelDay, addDays, validDay, GRACE_MIN, STALE_SENDING_MIN, SLOTS,
} from "../../../_wa.js";
import { hayomyomSource } from "../_hayomyom.js";

const iso = ms => new Date(ms).toISOString();

export async function onRequest(ctx) {
  const { request, env, params } = ctx;
  const denied = requireN8n(request, env);
  if (denied) return denied;
  if (!env.DB) return json({ error: "no-db" }, 503);
  const route = (params.path || []).join("/");
  const method = request.method;
  try {
    if (method === "GET" && route === "due") return await due(request, env);
    if (method === "GET" && route === "pending") return await pending(request, env);
    if (method === "POST" && route === "approve") return await tgApprove(env, await readJson(request));
    if (method === "POST" && route === "cancel") return await tgCancel(env, await readJson(request));
    if (method === "POST" && route === "claim") return await claim(request, env, await readJson(request));
    if (method === "POST" && route === "result") return await result(env, await readJson(request));
    if (method === "POST" && route === "reminded") return await reminded(env, await readJson(request));
    if (method === "POST" && route === "prepare") {
      const b = (await readJson(request)) || {};
      const day = validDay(b.day) ? b.day : addDays(israelDay(), 1);
      return json(await prepareDay(env, day, { hayomyom: hayomyomSource }));
    }
    if (method === "POST" && route === "capabilities") return await capabilities(env, await readJson(request));
    if (method === "POST" && route === "legacy") return await legacy(env, await readJson(request, 200000));
    if (method === "GET" && route === "legacy-actions") {
      const r = await env.DB.prepare("SELECT id, name FROM wa_legacy_triggers WHERE action = 'deactivate_requested'").all();
      return json({ actions: (r.results || []).map(x => ({ ...x, workflowId: x.id.replace(/^n8n:/, "") })) });
    }
    if (method === "POST" && route === "legacy-ack") {
      const b = await readJson(request);
      if (!b || typeof b.id !== "string") return json({ error: "bad-request" }, 400);
      const id = b.id.startsWith("n8n:") ? b.id : "n8n:" + b.id;
      if (b.ok) await env.DB.prepare("UPDATE wa_legacy_triggers SET action = 'deactivated', active = 0, updated = datetime('now') WHERE id = ?1 AND action = 'deactivate_requested'").bind(id).run();
      await event(env, { kind: "legacy", level: b.ok ? "info" : "error", detail: `${id}: ${b.ok ? "הושבת" : "השבתה נכשלה " + String(b.error || "")}` }).run();
      return json({ ok: true });
    }
    return json({ error: "not-found" }, 404);
  } catch (e) {
    await event(env, { kind: "server", level: "error", detail: "n8n/" + route + ": " + (e && e.message) }).run().catch(() => {});
    return json({ error: "server-error" }, 500);
  }
}

async function due(request, env) {
  const now = Date.now(), nowIso = iso(now), graceIso = iso(now - GRACE_MIN * 60000);
  const origin = new URL(request.url).origin;
  const settings = await getSettings(env);

  // 1. Claims that never reported back: unknown, never retried automatically (could already be published).
  const stale = await env.DB.prepare(
    "UPDATE wa_posts SET status = 'unknown', last_error = 'אין תשובה מ-n8n — יש לבדוק ידנית אם פורסם', updated = datetime('now') WHERE status = 'sending' AND claimed_at < ?1 RETURNING id, day, slot")
    .bind(iso(now - STALE_SENDING_MIN * 60000)).all();
  for (const p of stale.results || []) await event(env, { post: p, kind: "unknown", level: "error", detail: "נעילה ללא תשובה" }).run();

  // 2. Missed the window: never published late.
  const expired = await env.DB.prepare(
    "UPDATE wa_posts SET status = 'expired', last_error = CASE status WHEN 'draft' THEN 'לא אושר בזמן' ELSE 'לא נשלח בחלון הזמן' END, updated = datetime('now') WHERE status IN ('draft','approved') AND scheduled_at < ?1 RETURNING id, day, slot")
    .bind(graceIso).all();
  for (const p of expired.results || []) await event(env, { post: p, kind: "expired", level: "warn", detail: "חלון הזמן עבר" }).run();
  // Reported to n8n once (the UPDATE above only matches each post once) so it can notify the admin. Disabled types are not reported.
  const expiredReport = (expired.results || []).filter(p => settings.enabled[p.slot])
    .map(p => ({ id: p.id, day: p.day, slot: p.slot, label: SLOTS[p.slot]?.label || p.slot }));

  // 3. Approved posts whose time has come.
  const rows = (await env.DB.prepare(
    `SELECT p.*, m.mime FROM wa_posts p LEFT JOIN wa_media m ON m.post_id = p.id AND m.version = p.version
     WHERE p.status = 'approved' AND p.approved_version = p.version AND p.scheduled_at <= ?1 AND p.scheduled_at >= ?2
     ORDER BY p.scheduled_at`).bind(nowIso, graceIso).all()).results || [];

  const send = [], manual = [];
  for (const p of rows) {
    if (!settings.enabled[p.slot]) { await block(env, p, "סוג פרסום מושבת"); continue; }
    if (!p.mime) { await block(env, p, "אין תמונה מאושרת"); continue; }
    const guard = await calendarGuard(p.day, nowIso);
    if (guard.blocked) { await block(env, p, guard.reason); continue; }
    const media_url = await signedMediaUrl(env, origin, p);
    if (!media_url) return json({ error: "media-secret-not-configured" }, 503);
    const item = { id: p.id, day: p.day, slot: p.slot, target: p.target, text: p.text, media_url, mime: p.mime, fileName: `yom-beyomo-${p.day}-${p.slot}.jpg` };
    if (p.target === "channel" && settings.channel_mode !== "auto") {
      await env.DB.prepare("UPDATE wa_posts SET status = 'manual_due', updated = datetime('now') WHERE id = ?1 AND status = 'approved'").bind(p.id).run();
      await event(env, { post: p, kind: "manual_due", detail: "פרסום ידני מסייע: ממתין לפרסום בערוץ" }).run();
    } else send.push(item);
  }
  // 4. Manual-assisted posts not yet sent to the admin as a reminder.
  const pending = (await env.DB.prepare(
    `SELECT p.*, m.mime FROM wa_posts p JOIN wa_media m ON m.post_id = p.id AND m.version = p.version
     WHERE p.status = 'manual_due' AND p.reminded_at IS NULL AND p.scheduled_at >= ?1`).bind(graceIso).all()).results || [];
  for (const p of pending)
    manual.push({ id: p.id, day: p.day, slot: p.slot, text: p.text, media_url: await signedMediaUrl(env, origin, p), mime: p.mime,
      fileName: `yom-beyomo-${p.day}-${p.slot}.jpg`, channel_link: settings.channel_link || "" });
  return json({ now: nowIso, channel_mode: settings.channel_mode, send, manual, expired: expiredReport });
}

/** Drafts still waiting for approval, for the Telegram reminder (20:00 for tomorrow, 07:00 for today).
    quiet = true during Shabbat / Yom Tov (or when the calendar is unreadable): n8n then sends nothing. */
async function pending(request, env) {
  const url = new URL(request.url), now = Date.now();
  const forWhat = url.searchParams.get("for") === "today" ? "today" : "tomorrow";
  const day = forWhat === "today" ? israelDay(now) : addDays(israelDay(now), 1);
  const settings = await getSettings(env);
  const quiet = await quietNow(now);
  const rows = (await env.DB.prepare(
    "SELECT id, day, slot, version, scheduled_at, text, hebrew_date FROM wa_posts WHERE day = ?1 AND status = 'draft' AND scheduled_at > ?2 ORDER BY scheduled_at, slot")
    .bind(day, iso(now)).all()).results || [];
  const origin = url.origin, items = [];
  for (const p of rows.filter(p => settings.enabled[p.slot])) items.push({
    id: p.id, version: p.version, slot: p.slot, label: SLOTS[p.slot]?.label || p.slot, scheduled_at: p.scheduled_at,
    time: SLOTS[p.slot]?.time || "", hebrew_date: p.hebrew_date || "", text: p.text,
    approve_url: `${settings.site_url}/admin/whatsapp?day=${p.day}&focus=${p.slot}`,
    // headless browser opens render_url → the page draws the image and stores it for this exact version;
    // preview_url then serves that image to Telegram (valid until after the publication time).
    render_url: await signedRenderUrl(env, origin, p),
    preview_url: await signedMediaUrl(env, origin, p, 16 * 3600),
  });
  return json({ day, for: forWhat, quiet: !!quiet.blocked, quiet_reason: quiet.blocked ? quiet.reason : null, items });
}

async function block(env, p, reason) {
  await env.DB.prepare("UPDATE wa_posts SET status = 'blocked', last_error = ?2, updated = datetime('now') WHERE id = ?1 AND status = 'approved'").bind(p.id, reason).run();
  await event(env, { post: p, kind: "blocked", level: "warn", detail: reason }).run();
}

async function claim(request, env, b) {
  if (!b || !Number.isInteger(b.id)) return json({ error: "bad-request" }, 400);
  const p = await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(b.id).first();
  if (!p || p.status !== "approved" || p.approved_version !== p.version) return json({ ok: false, error: "not-claimable", status: p?.status }, 409);
  const settings = await getSettings(env);
  if (!settings.enabled[p.slot]) return json({ ok: false, error: "disabled" }, 409);
  if (p.target === "channel" && settings.channel_mode !== "auto") return json({ ok: false, error: "manual-mode" }, 409);
  const now = Date.now();
  if (Date.parse(p.scheduled_at) > now || Date.parse(p.scheduled_at) < now - GRACE_MIN * 60000) return json({ ok: false, error: "outside-window" }, 409);
  const guard = await calendarGuard(p.day, iso(now));
  if (guard.blocked) { await block(env, p, guard.reason); return json({ ok: false, error: "blocked", reason: guard.reason }, 409); }

  const token = crypto.randomUUID();
  try {
    // Transaction: the ledger insert fails on (day, slot) if anything was ever sent for this slot,
    // and the status update only succeeds from 'approved'. Both happen or neither.
    const [ins, upd] = await env.DB.batch([
      env.DB.prepare("INSERT INTO wa_send_ledger (day, slot, post_id, claim_token) SELECT day, slot, id, ?2 FROM wa_posts WHERE id = ?1 AND status = 'approved' AND approved_version = version").bind(p.id, token),
      env.DB.prepare("UPDATE wa_posts SET status = 'sending', claim_token = ?2, claimed_at = ?3, updated = datetime('now') WHERE id = ?1 AND status = 'approved' AND approved_version = version").bind(p.id, token, iso(now)),
    ]);
    if (!ins.meta?.changes || !upd.meta?.changes) return json({ ok: false, error: "race" }, 409);
  } catch (e) {
    await env.DB.prepare("UPDATE wa_posts SET status = 'cancelled', last_error = 'כפילות: כבר נשלח פרסום למשבצת זו היום', updated = datetime('now') WHERE id = ?1 AND status = 'approved'").bind(p.id).run();
    await event(env, { post: p, kind: "duplicate", level: "error", detail: "נחסם על ידי wa_send_ledger" }).run();
    return json({ ok: false, error: "duplicate" }, 409);
  }
  await event(env, { post: p, kind: "claim", detail: "n8n נעל את הפרסום" }).run();
  return json({ ok: true, token });
}

async function result(env, b) {
  if (!b || !Number.isInteger(b.id) || typeof b.token !== "string" || !["sent", "not_sent", "unknown"].includes(b.outcome))
    return json({ error: "bad-request" }, 400);
  const p = await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(b.id).first();
  if (!p || p.status !== "sending" || p.claim_token !== b.token) return json({ ok: false, error: "no-such-claim" }, 409);
  const err = b.error ? String(b.error).slice(0, 1000) : null;
  if (b.outcome === "sent") {
    await env.DB.prepare("UPDATE wa_posts SET status = 'sent', sent_at = datetime('now'), provider_message_id = ?2, last_error = NULL, updated = datetime('now') WHERE id = ?1")
      .bind(p.id, b.message_id ? String(b.message_id).slice(0, 200) : null).run();
    await event(env, { post: p, kind: "sent", detail: "פורסם" + (b.message_id ? " · " + b.message_id : "") }).run();
  } else if (b.outcome === "not_sent") {
    // Evolution refused the request before sending (4xx etc.): the slot is freed for a manual retry only.
    await env.DB.batch([
      env.DB.prepare("UPDATE wa_posts SET status = 'failed', last_error = ?2, updated = datetime('now') WHERE id = ?1").bind(p.id, err || "שגיאה"),
      env.DB.prepare("DELETE FROM wa_send_ledger WHERE day = ?1 AND slot = ?2 AND claim_token = ?3").bind(p.day, p.slot, b.token),
    ]);
    await event(env, { post: p, kind: "error", level: "error", detail: err || "שליחה נכשלה" }).run();
  } else {
    await env.DB.prepare("UPDATE wa_posts SET status = 'unknown', last_error = ?2, updated = datetime('now') WHERE id = ?1").bind(p.id, err || "תוצאה לא ודאית").run();
    await event(env, { post: p, kind: "unknown", level: "error", detail: err || "תוצאה לא ודאית — לבדוק בוואטסאפ" }).run();
  }
  return json({ ok: true });
}

async function reminded(env, b) {
  if (!b || !Number.isInteger(b.id)) return json({ error: "bad-request" }, 400);
  const r = await env.DB.prepare("UPDATE wa_posts SET reminded_at = datetime('now') WHERE id = ?1 AND status = 'manual_due' AND reminded_at IS NULL RETURNING id, day, slot").bind(b.id).first();
  if (r) await event(env, { post: r, kind: "reminder", detail: "התזכורת לפרסום ידני נשלחה למנהל" }).run();
  return json({ ok: !!r });
}

async function capabilities(env, b) {
  if (!b || typeof b !== "object") return json({ error: "bad-request" }, 400);
  const allowed = ["evolution_version", "evolution_reachable", "instance", "connection_state", "send_text", "send_media", "send_status", "newsletter_send", "find_channels", "notes"];
  const stmts = [];
  for (const k of allowed) if (k in b) stmts.push(env.DB.prepare("INSERT INTO wa_capabilities (key, value, checked) VALUES (?1, ?2, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, checked = excluded.checked").bind(k, JSON.stringify(b[k]).slice(0, 2000)));
  if (stmts.length) await env.DB.batch(stmts);
  await event(env, { kind: "capabilities", detail: `Evolution ${b.evolution_version || "?"} · מצב ${b.connection_state || "?"} · ערוצים: ${b.find_channels || "?"}` }).run();
  return json({ ok: true, stored: stmts.length });
}

async function legacy(env, b) {
  if (!b || !Array.isArray(b.workflows)) return json({ error: "bad-request" }, 400);
  const stmts = [];
  for (const w of b.workflows.slice(0, 200)) {
    if (!w || (typeof w.id !== "string" && typeof w.id !== "number")) continue;
    stmts.push(env.DB.prepare(
      `INSERT INTO wa_legacy_triggers (id, name, source, active, detail) VALUES (?1, ?2, 'n8n', ?3, ?4)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, active = excluded.active, detail = excluded.detail, updated = datetime('now'),
         action = CASE WHEN wa_legacy_triggers.action = 'deactivated' AND excluded.active = 1 THEN 'none' ELSE wa_legacy_triggers.action END`)
      .bind("n8n:" + w.id, String(w.name || "").slice(0, 200), w.active ? 1 : 0, String(w.detail || "").slice(0, 500)));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true, count: stmts.length });
}

/* ---------- Telegram buttons (the n8n workflow checks that the click comes from the admin's own chat) ---------- */
async function tgApprove(env, b) {
  if (!b || !Number.isInteger(b.id) || !Number.isInteger(b.version)) return json({ error: "bad-request" }, 400);
  const p = await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(b.id).first();
  if (!p) return json({ ok: false, error: "not-found", message: "Publication introuvable." }, 404);
  if (p.status !== "draft") return json({ ok: false, error: "not-draft", status: p.status, message: "Déjà traité (" + p.status + ")." }, 409);
  if (p.version !== b.version) return json({ ok: false, error: "stale-version", message: "Modifié depuis ce message : ouvre la page pour vérifier et approuver." }, 409);
  const settings = await getSettings(env);
  if (!settings.enabled[p.slot]) return json({ ok: false, error: "disabled", message: "Ce type de publication est désactivé dans les réglages." }, 409);
  const problems = await approvalProblems(env, p);
  const media = await env.DB.prepare("SELECT width, height FROM wa_media WHERE post_id = ?1 AND version = ?2").bind(p.id, p.version).first();
  const size = SLOTS[p.slot];
  if (!media) problems.push("אין תמונה לגרסה זו");
  else if (media.width !== size.w || media.height !== size.h) problems.push("גודל תמונה שגוי");
  if (problems.length) return json({ ok: false, error: "cannot-approve", problems, message: "Impossible d'approuver : " + problems.join(" · ") }, 422);
  const r = await env.DB.batch([
    env.DB.prepare("UPDATE wa_posts SET status = 'approved', approved_version = version, approved_at = datetime('now'), approved_by = 'telegram', last_error = NULL, updated = datetime('now') WHERE id = ?1 AND status = 'draft' AND version = ?2")
      .bind(p.id, p.version),
    event(env, { post: p, kind: "approve", detail: `אושר מטלגרם (גרסה ${p.version})` }),
  ]);
  if (!r[0].meta?.changes) return json({ ok: false, error: "race", message: "Modifié entre-temps, réessaie depuis la page." }, 409);
  return json({ ok: true, label: SLOTS[p.slot].label, time: SLOTS[p.slot].time, day: p.day });
}

async function tgCancel(env, b) {
  if (!b || !Number.isInteger(b.id) || !Number.isInteger(b.version)) return json({ error: "bad-request" }, 400);
  const p = await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(b.id).first();
  if (!p) return json({ ok: false, error: "not-found", message: "Publication introuvable." }, 404);
  if (!["draft", "approved"].includes(p.status)) return json({ ok: false, error: "bad-transition", status: p.status, message: "Trop tard : statut " + p.status + "." }, 409);
  const r = await env.DB.prepare("UPDATE wa_posts SET status = 'cancelled', approved_version = NULL, updated = datetime('now') WHERE id = ?1 AND status IN ('draft','approved')").bind(p.id).run();
  if (!r.meta?.changes) return json({ ok: false, error: "race", message: "Modifié entre-temps." }, 409);
  await event(env, { post: p, kind: "cancel", detail: "בוטל מטלגרם" }).run();
  return json({ ok: true, label: SLOTS[p.slot].label, day: p.day });
}
