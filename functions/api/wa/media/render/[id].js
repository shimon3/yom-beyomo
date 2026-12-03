/* Server-side render page of a draft (for the Telegram "Publier" button).
   GET  /api/wa/media/render/:id?v=&exp=&sig= → page that draws the image with the SAME code as the admin page
   POST (same URL)  {image: base64 JPEG}        → stores it as the image of that exact draft version
   Opened only by the headless browser next to n8n, with a short-lived HMAC signature issued to n8n.
   It never approves anything: approval stays an explicit action (admin page or Telegram button). */
import { json, readJson, getSettings, verifyRenderSig, sanitizeStyle, SLOTS, sha256Hex, b64ToBytes, imageInfo, event, bytesToB64 } from "../../../../_wa.js";
import { RENDER_JS } from "../../../../_wa_render_js.js";

const MAX_IMAGE = 1_500_000;
const deny = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });

async function load(request, env, params) {
  const url = new URL(request.url);
  const id = Number(params.id), v = Number(url.searchParams.get("v"));
  if (!env.DB || !Number.isInteger(id) || !Number.isInteger(v)) return null;
  if (!(await verifyRenderSig(env, id, v, url.searchParams.get("exp"), url.searchParams.get("sig")))) return null;
  const p = await env.DB.prepare("SELECT * FROM wa_posts WHERE id = ?1").bind(id).first();
  if (!p || p.version !== v || p.status !== "draft") return null;
  return p;
}

export async function onRequestGet({ request, env, params }) {
  const p = await load(request, env, params);
  if (!p) return deny();
  const settings = await getSettings(env);
  let style = {};
  try { style = JSON.parse(p.style || "{}"); } catch {}
  style = sanitizeStyle({ ...settings.default_style, ...style });
  let asset = null;
  if (style.asset) {
    const a = await env.DB.prepare("SELECT mime, data FROM wa_assets WHERE id = ?1").bind(style.asset).first();
    if (a) asset = `data:${a.mime};base64,${bytesToB64(a.data instanceof ArrayBuffer ? a.data : new Uint8Array(a.data))}`;
  }
  const morning = await env.DB.prepare("SELECT text FROM wa_posts WHERE day = ?1 AND slot = 'channel_morning'").bind(p.day).first();
  const data = {
    post: { id: p.id, slot: p.slot, text: p.text, hebrew_date: p.hebrew_date, size: { w: SLOTS[p.slot].w, h: SLOTS[p.slot].h } },
    style, asset, siteUrl: settings.site_url, channelMorningText: morning?.text || "",
  };
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/[^A-Za-z0-9]/g, "");
  const fonts = "https://fonts.googleapis.com/css2?family=Frank+Ruhl+Libre:wght@400;700&family=Assistant:wght@400;600;700&family=Heebo:wght@400;700&family=Rubik:wght@400;700&family=David+Libre:wght@400;700&family=Noto+Serif+Hebrew:wght@400;700&family=Secular+One&family=Suez+One&display=swap";
  const html = `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<link rel="stylesheet" href="${fonts}"><style nonce="${nonce}">html,body{margin:0;background:#fff}</style></head>
<body><canvas id="c"></canvas>
<script nonce="${nonce}">
"use strict";
const DATA = ${JSON.stringify(data).replace(/</g, "\\u003c")};
const RENDER_ENV = { siteUrl: () => DATA.siteUrl, channelMorningText: () => DATA.channelMorningText, assetUrl: () => DATA.asset };
${RENDER_JS}
(async () => {
  try {
    const c = document.getElementById("c");
    await document.fonts.ready;
    await render(c, DATA.post, DATA.style);
    const b64 = await toB64(await canvasJpeg(c));
    const r = await fetch(location.href, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: b64 }) });
    document.body.dataset.done = r.ok ? "ok" : "error:" + r.status;
  } catch (e) { document.body.dataset.done = "error:" + (e && e.message); }
})();
</script></body></html>`;
  return new Response(html, { headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex",
    "content-security-policy": [
      "default-src 'none'", `script-src 'nonce-${nonce}'`, `style-src 'nonce-${nonce}' https://fonts.googleapis.com`,
      "font-src https://fonts.gstatic.com", "img-src 'self' data: blob:", "connect-src 'self'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'"].join("; "),
    "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" } });
}

export async function onRequestPost({ request, env, params }) {
  const p = await load(request, env, params);
  if (!p) return deny();
  const b = await readJson(request, MAX_IMAGE * 1.4 + 2000);
  let bytes, info;
  try { bytes = b64ToBytes(b?.image || ""); info = imageInfo(bytes); } catch { info = null; }
  const size = SLOTS[p.slot];
  if (!info || info.width !== size.w || info.height !== size.h || bytes.length > MAX_IMAGE) return json({ ok: false, error: "bad-image" }, 422);
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO wa_media (post_id, version, mime, width, height, sha256, data)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM wa_posts WHERE id = ?1 AND version = ?2 AND status = 'draft')`)
      .bind(p.id, p.version, info.mime, info.width, info.height, await sha256Hex(bytes), bytes),
    event(env, { post: p, kind: "preview", detail: `תמונה נוצרה בשרת לתצוגה בטלגרם (גרסה ${p.version})` }),
  ]);
  return json({ ok: !!r[0].meta?.changes });
}
