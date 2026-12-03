// Shared logic for the WhatsApp Manager (admin API, n8n API, signed media).
// Nothing here talks to Evolution API: the Evolution key lives only in n8n on the VPS.

export const TZ = "Asia/Jerusalem";
export const SLOTS = {
  channel_morning: { target: "channel", time: "07:30", w: 1080, h: 1080, label: "ערוץ · בוקר" },
  status_morning:  { target: "status",  time: "07:30", w: 1080, h: 1920, label: "סטטוס · בוקר" },
  channel_evening: { target: "channel", time: "18:00", w: 1080, h: 1080, label: "ערוץ · מחשבה חסידית" },
};
export const SLOT_IDS = Object.keys(SLOTS);
export const GRACE_MIN = 60;          // an approved post not sent within 60 min of its time expires (never sent late)
export const STALE_SENDING_MIN = 15;  // a claim without result after 15 min becomes "unknown" (never retried automatically)
export const FONTS = ["Frank Ruhl Libre", "Assistant", "Heebo", "Rubik", "David Libre", "Noto Serif Hebrew", "Secular One", "Suez One"];
export const MAX_TEXT = 1000;          // WhatsApp caption limit is ~1024 characters

export const json = (o, status = 200, extra = {}) => new Response(JSON.stringify(o), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store",
    "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow", ...extra },
});

export async function readJson(request, max = 64000) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > max) return null;
  const text = await request.text();
  if (text.length > max) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/* ---------- time (Asia/Jerusalem) ---------- */
export const israelDay = (ms = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(ms));
export const validDay = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d + "T12:00:00Z"));
export const addDays = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
export const weekday = day => new Date(day + "T12:00:00Z").getUTCDay(); // 0 = Sunday … 6 = Saturday
function tzOffsetMs(utcMs) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utcMs;
}
/** "2026-12-01" + "07:30" in Israel → UTC ISO string (handles DST). */
export function zonedToUtc(day, hhmm) {
  const [y, m, d] = day.split("-").map(Number), [hh, mm] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let utc = guess - tzOffsetMs(guess);
  utc = guess - tzOffsetMs(utc);
  return new Date(utc).toISOString();
}

/* ---------- settings & events ---------- */
export async function getSettings(env) {
  const rows = (await env.DB.prepare("SELECT key, value FROM wa_settings").all()).results || [];
  const s = {};
  for (const r of rows) { try { s[r.key] = JSON.parse(r.value); } catch { /* ignore broken value */ } }
  s.enabled = { channel_morning: false, status_morning: false, channel_evening: false, ...(s.enabled || {}) };
  s.channel_mode = s.channel_mode === "auto" ? "auto" : "manual";
  s.site_url = typeof s.site_url === "string" && /^https:\/\//.test(s.site_url) ? s.site_url.replace(/\/$/, "") : "https://yombeyomo.com";
  s.default_style = sanitizeStyle(s.default_style || {});
  return s;
}
export const setSetting = (env, key, value) =>
  env.DB.prepare("INSERT INTO wa_settings (key, value, updated) VALUES (?1, ?2, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated")
    .bind(key, JSON.stringify(value));
export const event = (env, { post, kind, level = "info", detail = "" }) =>
  env.DB.prepare("INSERT INTO wa_events (post_id, day, slot, kind, level, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(post?.id ?? null, post?.day ?? null, post?.slot ?? null, kind, level, String(detail || "").slice(0, 2000));

/* ---------- style validation ---------- */
const HEX = /^#[0-9a-f]{6}$/i;
export function sanitizeStyle(s) {
  const d = { bg: "#151B30", accent: "#D9AE57", text: "#F4EDDF", font: "Frank Ruhl Libre", bodyFont: "Assistant", asset: null };
  const o = { ...d };
  if (s && typeof s === "object") {
    for (const k of ["bg", "accent", "text"]) if (HEX.test(s[k] || "")) o[k] = s[k].toUpperCase();
    for (const k of ["font", "bodyFont"]) if (FONTS.includes(s[k])) o[k] = s[k];
    if (Number.isInteger(s.asset) && s.asset > 0) o.asset = s.asset;
  }
  return o;
}

/* ---------- Shabbat / Yom Tov guard (fail-closed) ----------
   Hebcal, Jerusalem (geonameid 281184), Israel holiday schedule, candle lighting 40 min
   before sunset and Havdalah at tzeit (8.5°). A post is blocked:
   - on Saturday and on any Yom Tov day;
   - on a day with candle lighting, from 30 min before candle lighting;
   - if the calendar cannot be read (no data = no publication). */
const GUARD_MARGIN_MIN = 30;
export async function calendarGuard(day, atIso, fetchImpl = fetch, { exactTime = false } = {}) {
  // exactTime: on Saturday, only block until Havdalah (used to decide whether a notification may go out now).
  if (weekday(day) === 6 && !exactTime) return { blocked: true, reason: "שבת" };
  const url = `https://www.hebcal.com/hebcal?v=1&cfg=json&maj=on&min=off&mod=off&nx=off&ss=off&mf=off&s=off&c=on&b=40&M=on&i=on&geo=geoname&geonameid=281184&start=${addDays(day, -1)}&end=${day}`;
  let items;
  try {
    const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10000), cf: { cacheTtl: 3600 } });
    if (!res.ok) throw new Error("http " + res.status);
    items = (await res.json()).items;
    if (!Array.isArray(items)) throw new Error("format");
  } catch (e) {
    return { blocked: true, unknown: true, reason: "לוח השנה (Hebcal) לא זמין — אין פרסום ללא בדיקה" };
  }
  const at = Date.parse(atIso);
  for (const it of items) {
    const d = String(it.date || "");
    if (it.category === "holiday" && it.yomtov === true && d.slice(0, 10) === day)
      return { blocked: true, reason: "יום טוב: " + (it.hebrew || it.title || "") };
    if (it.category === "candles" && d.slice(0, 10) === day && Number.isFinite(Date.parse(d)) && at >= Date.parse(d) - GUARD_MARGIN_MIN * 60000)
      return { blocked: true, reason: "אחרי הדלקת נרות (" + d.slice(11, 16) + ")" };
    if (it.category === "havdalah" && d.slice(0, 10) === day && Number.isFinite(Date.parse(d)) && at < Date.parse(d))
      return { blocked: true, reason: "לפני הבדלה (" + d.slice(11, 16) + ")" };
  }
  return { blocked: false };
}

/** Is it Shabbat / Yom Tov right now in Israel? Used to hold back notifications (fail-closed). */
export async function quietNow(nowMs = Date.now(), fetchImpl = fetch) {
  return calendarGuard(israelDay(nowMs), new Date(nowMs).toISOString(), fetchImpl, { exactTime: true });
}

/* ---------- content sources (the same ones the site uses) ---------- */
const NIQQUD = /[֑-ׇ]/g;
export const stripNiqqud = s => String(s || "").replace(NIQQUD, "");
const ONES = ["", "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט"], TENS = ["", "י", "כ", "ל", "מ", "נ", "ס", "ע", "פ", "צ"], HUNDREDS = ["", "ק", "ר", "ש", "ת"];
export function gematria(n) {
  let s = HUNDREDS[Math.floor(n / 100)] || "", r = n % 100;
  if (r === 15) s += "טו"; else if (r === 16) s += "טז"; else s += TENS[Math.floor(r / 10)] + ONES[r % 10];
  return s.length > 1 ? s.slice(0, -1) + "״" + s.slice(-1) : s + "׳";
}
// Chabad monthly Tehillim cycle by Hebrew day of month (same table as index.html).
const TEHILLIM = [[1,9],[10,17],[18,22],[23,28],[29,34],[35,38],[39,43],[44,48],[49,54],[55,59],
  [60,65],[66,68],[69,71],[72,76],[77,78],[79,82],[83,87],[88,89],[90,96],[97,103],
  [104,105],[106,107],[108,112],[113,118],"119:1-96","119:97-176",[120,134],[135,139],[140,144],[145,150]];
export function tehillimLabel(hd, nextHd) {
  const e = hd === 29 && nextHd === 1 ? [140, 150] : TEHILLIM[Math.min(hd, 30) - 1];
  if (!e) return null;
  if (Array.isArray(e)) return `פרקים ${gematria(e[0])}–${gematria(e[1])}`;
  return e === "119:1-96" ? "פרק קי״ט, פסוקים א׳–צ״ו" : "פרק קי״ט, פסוקים צ״ז–קע״ו";
}
const ALIYA = ["ראשונה", "שנייה", "שלישית", "רביעית", "חמישית", "שישית", "שביעית"];

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error("http " + res.status);
  return res.json();
}
export async function hebrewDate(day, fetchImpl = fetch) {
  const j = await getJson(fetchImpl, `https://www.hebcal.com/converter?cfg=json&date=${day}&g2h=1&strict=1&lg=he`);
  return { hd: j.hd, hm: j.hm, hy: j.hy, hebrew: stripNiqqud(j.hebrew) };
}

/** Collects the day's study references. Only data returned by the sources is used; missing pieces are left out. */
export async function dailySources(day, { fetchImpl = fetch, hayomyom } = {}) {
  const out = { day, missing: [] };
  const [h, hn, cal, hy] = await Promise.allSettled([
    hebrewDate(day, fetchImpl), hebrewDate(addDays(day, 1), fetchImpl),
    getJson(fetchImpl, `https://www.sefaria.org/api/calendars?year=${day.slice(0, 4)}&month=${+day.slice(5, 7)}&day=${+day.slice(8, 10)}&diaspora=0&timezone=${encodeURIComponent(TZ)}`),
    hayomyom ? hayomyom(day) : Promise.reject(new Error("no source")),
  ]);
  if (h.status === "fulfilled") out.hebrew = h.value; else out.missing.push("hebrew-date");
  if (h.status === "fulfilled" && hn.status === "fulfilled") out.tehillim = tehillimLabel(h.value.hd, hn.value.hd);
  if (cal.status === "fulfilled") {
    const items = cal.value.calendar_items || [];
    const find = re => items.find(i => re.test(i.title?.en || ""));
    const parasha = find(/^Parashat Hashavua$/i), tanya = find(/^Tanya Yomi$/i), rambam = find(/^Daily Rambam \(3 Chapters\)$/i);
    const wd = weekday(day);
    if (parasha?.displayValue?.he && wd <= 5) out.chumash = `פרשת ${parasha.displayValue.he}, עלייה ${ALIYA[wd]}`;
    // Sefaria's Tanya Yomi display value is only a date ("כ כסלו"): use the Hebrew name of the starting reference.
    if (tanya?.ref) {
      try {
        const t = await getJson(fetchImpl, `https://www.sefaria.org/api/v3/texts/${encodeURIComponent(tanya.ref)}?return_format=text_only`);
        const he = String(t.heRef || "").split("; ").pop().replace(/^תניא,\s*/, "");
        if (he) out.tanya = `${he} ואילך`;
      } catch { /* left out rather than guessed */ }
    }
    if (rambam?.displayValue?.he) out.rambam = rambam.displayValue.he;
  } else out.missing.push("sefaria");
  if (hy.status === "fulfilled") {
    const r = (hy.value.readings || []).find(x => Array.isArray(x.paragraphs) && x.paragraphs.length) || (hy.value.readings || [])[0];
    if (r) out.hayomyom = { label: r.label || "", paragraphs: r.paragraphs || [], credit: r.credit || "", url: r.url || "", machine: !!r.machine };
  } else out.missing.push("hayomyom");
  return out;
}

function excerpt(paragraphs, max = 650) {
  let s = "";
  for (const p of paragraphs) {
    const next = s ? s + "\n\n" + p : p;
    if (next.length <= max) { s = next; continue; }
    if (!s) { const cut = p.slice(0, max); s = cut.slice(0, Math.max(cut.lastIndexOf(" "), 200)) + " …"; }
    else s += "\n\n…";
    break;
  }
  return s;
}

/** Builds the three drafts of a day. Texts only quote the sources verbatim, never generate. */
export function buildDraftTexts(src, siteUrl) {
  const link = `${siteUrl}/?d=${src.day}`;
  const date = src.hebrew?.hebrew || "";
  const lines = [
    src.chumash && `📖 חומש: ${src.chumash}`,
    src.tehillim && `🎵 תהילים: ${src.tehillim}`,
    src.tanya && `📜 תניא: ${src.tanya}`,
    src.rambam && `⚖️ רמב״ם: ${src.rambam}`,
    src.hayomyom?.label && `✨ היום יום: ${src.hayomyom.label}`,
  ].filter(Boolean);
  const morning = [`☀️ *יום ביומו*${date ? " — " + date : ""}`, "", "שיעורי חת״ת להיום:", ...lines, "", "כל הלימוד היומי במקום אחד:", link].join("\n");
  const status = [`${date ? date + " · " : ""}שיעורי היום ביום ביומו`, link].join("\n");
  let evening = "", source_ref = null, source_url = null;
  const hy = src.hayomyom;
  if (hy && hy.paragraphs.length) {
    source_ref = `היום יום${hy.label ? ", " + hy.label : ""} — ${hy.credit || "ספריית ליובאוויטש"}`;
    source_url = hy.url || null;
    evening = [`🕯️ *מחשבה חסידית*${date ? " — " + date : ""}`, "", excerpt(hy.paragraphs), "", `— ${source_ref}`, link].join("\n");
  }
  return {
    channel_morning: { text: morning.slice(0, MAX_TEXT), source_ref: "שיעורי היום: Sefaria · Hebcal", source_url: link },
    status_morning: { text: status.slice(0, MAX_TEXT), source_ref: "שיעורי היום: Sefaria · Hebcal", source_url: link },
    channel_evening: { text: evening.slice(0, MAX_TEXT), source_ref, source_url, needsManual: !evening },
  };
}

/** Creates the drafts for a day (never overwrites a row that exists, unless regenerate on a draft). */
export async function prepareDay(env, day, { regenerate = false, fetchImpl = fetch, hayomyom } = {}) {
  const settings = await getSettings(env);
  const src = await dailySources(day, { fetchImpl, hayomyom });
  const texts = buildDraftTexts(src, settings.site_url);
  const style = JSON.stringify(settings.default_style);
  const report = { day, hebrew: src.hebrew?.hebrew || null, missing: src.missing, created: [], updated: [], blocked: [] };
  for (const slot of SLOT_IDS) {
    const cfg = SLOTS[slot], at = zonedToUtc(day, cfg.time), t = texts[slot];
    const guard = await calendarGuard(day, at, fetchImpl);
    const status = guard.blocked && !guard.unknown ? "blocked" : "draft";
    const r = await env.DB.prepare(
      `INSERT OR IGNORE INTO wa_posts (day, slot, target, scheduled_at, status, text, style, source_ref, source_url, hebrew_date, last_error)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`)
      .bind(day, slot, cfg.target, at, status, t.text, style, t.source_ref, t.source_url, src.hebrew?.hebrew || null,
        status === "blocked" ? guard.reason : (t.needsManual ? "מקור היום יום לא זמין — יש להזין טקסט ומקור ידנית" : null)).run();
    if (r.meta?.changes) {
      report.created.push(slot);
      if (status === "blocked") report.blocked.push({ slot, reason: guard.reason });
      await event(env, { post: { day, slot }, kind: status === "blocked" ? "blocked" : "draft", detail: status === "blocked" ? guard.reason : "טיוטה נוצרה" }).run();
    } else if (regenerate && t.text) {
      const u = await env.DB.prepare(
        `UPDATE wa_posts SET text = ?3, source_ref = ?4, source_url = ?5, hebrew_date = ?6, version = version + 1, updated = datetime('now')
         WHERE day = ?1 AND slot = ?2 AND status = 'draft'`)
        .bind(day, slot, t.text, t.source_ref, t.source_url, src.hebrew?.hebrew || null).run();
      if (u.meta?.changes) report.updated.push(slot);
    }
  }
  return report;
}

/* ---------- approval checks (admin page and Telegram) ---------- */
/** Everything that must hold before a draft may be approved, whoever approves it. Image checks are separate. */
export async function approvalProblems(env, p, fetchImpl = fetch) {
  const problems = [];
  if (!String(p.text || "").trim()) problems.push("טקסט ריק");
  if (String(p.text || "").length > MAX_TEXT) problems.push("טקסט ארוך מדי");
  if (p.slot === "channel_evening" && !(p.source_ref || "").trim()) problems.push("חסר מקור למחשבה החסידית (אין להמציא ציטוטים)");
  if (Date.parse(p.scheduled_at) <= Date.now()) problems.push("מועד הפרסום כבר עבר");
  const guard = await calendarGuard(p.day, p.scheduled_at, fetchImpl);
  if (guard.blocked) problems.push(guard.reason);
  const used = await env.DB.prepare("SELECT 1 FROM wa_send_ledger WHERE day = ?1 AND slot = ?2").bind(p.day, p.slot).first();
  if (used) problems.push("כבר פורסם פרסום למשבצת זו היום");
  return problems;
}

/* ---------- Telegram buttons: approve / cancel one exact draft version ---------- */
const R = (status, body) => ({ status, body });
export async function approveFromTelegram(env, id, version) {
  const p = await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(id).first();
  if (!p) return R(404, { ok: false, error: "not-found", message: "Publication introuvable." });
  if (p.status !== "draft") return R(409, { ok: false, error: "not-draft", status: p.status, message: "Déjà traité (" + p.status + ")." });
  if (p.version !== version) return R(409, { ok: false, error: "stale-version", message: "Modifié depuis ce message : ouvre la page pour vérifier et approuver." });
  const settings = await getSettings(env);
  if (!settings.enabled[p.slot]) return R(409, { ok: false, error: "disabled", message: "Ce type de publication est désactivé dans les réglages." });
  const problems = await approvalProblems(env, p);
  const media = await env.DB.prepare("SELECT width, height FROM wa_media WHERE post_id = ?1 AND version = ?2").bind(p.id, p.version).first();
  const size = SLOTS[p.slot];
  if (!media) problems.push("אין תמונה לגרסה זו");
  else if (media.width !== size.w || media.height !== size.h) problems.push("גודל תמונה שגוי");
  if (problems.length) return R(422, { ok: false, error: "cannot-approve", problems, message: "Impossible d'approuver : " + problems.join(" · ") });
  const r = await env.DB.batch([
    env.DB.prepare("UPDATE wa_posts SET status = 'approved', approved_version = version, approved_at = datetime('now'), approved_by = 'telegram', last_error = NULL, updated = datetime('now') WHERE id = ?1 AND status = 'draft' AND version = ?2")
      .bind(p.id, p.version),
    event(env, { post: p, kind: "approve", detail: `אושר מטלגרם (גרסה ${p.version})` }),
  ]);
  if (!r[0].meta?.changes) return R(409, { ok: false, error: "race", message: "Modifié entre-temps, réessaie depuis la page." });
  return R(200, { ok: true, label: size.label, time: size.time, day: p.day });
}
export async function cancelFromTelegram(env, id, version) {
  const p = await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(id).first();
  if (!p) return R(404, { ok: false, error: "not-found", message: "Publication introuvable." });
  if (!["draft", "approved"].includes(p.status)) return R(409, { ok: false, error: "bad-transition", status: p.status, message: "Trop tard : statut " + p.status + "." });
  const r = await env.DB.prepare("UPDATE wa_posts SET status = 'cancelled', approved_version = NULL, updated = datetime('now') WHERE id = ?1 AND status IN ('draft','approved')").bind(p.id).run();
  if (!r.meta?.changes) return R(409, { ok: false, error: "race", message: "Modifié entre-temps." });
  await event(env, { post: p, kind: "cancel", detail: "בוטל מטלגרם" }).run();
  return R(200, { ok: true, label: SLOTS[p.slot].label, day: p.day });
}
/** Telegram Bot API call with the bot token kept in Cloudflare (TG_BOT_TOKEN). */
export async function telegramApi(env, method, body, fetchImpl = fetch) {
  const token = String(env.TG_BOT_TOKEN || "");
  if (!/^\d+:[\w-]{20,}$/.test(token)) return { ok: false, description: "TG_BOT_TOKEN not configured" };
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    return await res.json();
  } catch (e) { return { ok: false, description: String(e && e.message) }; }
}

/* ---------- secrets ---------- */
const enc = new TextEncoder();
export function safeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}
/** n8n → Worker: Authorization: Bearer <WA_N8N_SECRET>. Fail-closed when not configured. */
export function requireN8n(request, env) {
  const secret = String(env.WA_N8N_SECRET || "");
  if (secret.length < 32) return json({ error: "n8n-secret-not-configured" }, 503);
  const h = request.headers.get("authorization") || "";
  if (!h.startsWith("Bearer ") || !safeEqual(h.slice(7), secret)) return json({ error: "unauthorized" }, 401);
  return null;
}
async function hmacHex(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}
const mediaSecret = env => String(env.WA_MEDIA_SECRET || "");
/** Short-lived signed URL so Evolution API can download the image without any key. */
export async function signedMediaUrl(env, origin, post, ttlSec = 3 * 3600) {
  const secret = mediaSecret(env);
  if (secret.length < 32) return null;
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = await hmacHex(secret, `${post.id}.${post.version}.${exp}`);
  return `${origin}/api/wa/media/${post.id}?v=${post.version}&exp=${exp}&sig=${sig}`;
}
/** Signed URL of the server-side render page (headless browser on the VPS → image of a draft for Telegram). */
export async function signedRenderUrl(env, origin, post, ttlSec = 30 * 60) {
  const secret = mediaSecret(env);
  if (secret.length < 32) return null;
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = await hmacHex(secret, `render.${post.id}.${post.version}.${exp}`);
  return `${origin}/api/wa/media/render/${post.id}?v=${post.version}&exp=${exp}&sig=${sig}`;
}
export async function verifyRenderSig(env, id, v, exp, sig) {
  const secret = mediaSecret(env);
  if (secret.length < 32 || !/^\d+$/.test(String(exp)) || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(await hmacHex(secret, `render.${id}.${v}.${exp}`), String(sig || ""));
}
export async function verifyMediaSig(env, id, v, exp, sig) {
  const secret = mediaSecret(env);
  if (secret.length < 32 || !/^\d+$/.test(String(exp)) || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(await hmacHex(secret, `${id}.${v}.${exp}`), String(sig || ""));
}
export async function sha256Hex(buf) {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export function b64ToBytes(b64) {
  const bin = atob(String(b64).replace(/^data:[^,]+,/, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function bytesToB64(bytes) {
  let s = ""; const u = new Uint8Array(bytes);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
/** Checks real JPEG/PNG magic bytes and dimensions. */
export function imageInfo(bytes) {
  const u = bytes;
  if (u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) {
    const dv = new DataView(u.buffer, u.byteOffset);
    return { mime: "image/png", width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (u[0] === 0xff && u[1] === 0xd8) {
    let i = 2;
    while (i + 9 < u.length) {
      if (u[i] !== 0xff) { i++; continue; }
      const m = u[i + 1], len = (u[i + 2] << 8) | u[i + 3];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m))
        return { mime: "image/jpeg", height: (u[i + 5] << 8) | u[i + 6], width: (u[i + 7] << 8) | u[i + 8] };
      i += 2 + len;
    }
  }
  return null;
}
