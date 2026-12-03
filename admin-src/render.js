/* Shared by the admin page and the server-side render page (/api/wa/media/render/:id).
   Each page defines RENDER_ENV = { siteUrl(), channelMorningText(), assetUrl(id) }. Edit here, then: node tools/embed-admin.mjs */
/* ---------- image rendering (canvas, in the browser) ---------- */
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;
const plainLine = s => s.replace(EMOJI, "").replace(/[*_~]/g, "").trim();
function parseText(text) {
  const lines = String(text || "").split("\n");
  const noUrl = lines.filter(l => !/^https?:\/\//.test(l.trim()));
  const header = plainLine(noUrl[0] || "");
  const items = noUrl.map(plainLine).filter(l => /^[^:]{2,20}:\s*\S/.test(l)).map(l => { const i = l.indexOf(":"); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
  const srcIdx = noUrl.findIndex(l => /^\s*—/.test(l));
  const body = noUrl.slice(1, srcIdx > 0 ? srcIdx : undefined).map(l => l.replace(/[*_~]/g, "")).join("\n").trim();
  const source = srcIdx > 0 ? plainLine(noUrl[srcIdx]).replace(/^—\s*/, "") : "";
  return { header, items, body, source };
}
function wrap(ctx, text, max) {
  const out = [];
  for (const para of String(text).split("\n")) {
    if (!para.trim()) { out.push(""); continue; }
    let line = "";
    for (const w of para.split(/\s+/)) { const t = line ? line + " " + w : w; if (ctx.measureText(t).width > max && line) { out.push(line); line = w; } else line = t; }
    if (line) out.push(line);
  }
  return out;
}
const imgCache = new Map();
function loadImg(src) {
  if (!imgCache.has(src)) imgCache.set(src, new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = src; }));
  return imgCache.get(src);
}
function alpha(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; }
async function render(canvas, post, style) {
  const { w: W, h: H } = post.size, ctx = canvas.getContext("2d"), st = style;
  canvas.width = W; canvas.height = H;
  try { await Promise.all([document.fonts.load(`700 80px "${st.font}"`), document.fonts.load(`400 40px "${st.bodyFont}"`), document.fonts.load(`700 40px "${st.bodyFont}"`)]); } catch {}
  ctx.fillStyle = st.bg; ctx.fillRect(0, 0, W, H);
  if (st.asset) {
    try {
      const im = await loadImg(RENDER_ENV.assetUrl(st.asset));
      const sc = Math.max(W / im.width, H / im.height), iw = im.width * sc, ih = im.height * sc;
      ctx.drawImage(im, (W - iw) / 2, (H - ih) / 2, iw, ih);
      ctx.fillStyle = alpha(st.bg, .78); ctx.fillRect(0, 0, W, H);
    } catch {}
  }
  const M = 80, vertical = H > W;
  ctx.strokeStyle = st.accent; ctx.lineWidth = 4; ctx.strokeRect(34, 34, W - 68, H - 68);
  ctx.lineWidth = 1.5; ctx.strokeRect(46, 46, W - 92, H - 92);
  let y = vertical ? 150 : 90;
  try {
    const logo = await loadImg("/icon-512.png"), s = vertical ? 190 : 130, x = (W - s) / 2, r = s * .22;
    ctx.save(); ctx.beginPath(); ctx.roundRect(x, y, s, s, r); ctx.clip(); ctx.drawImage(logo, x, y, s, s); ctx.restore();
    ctx.strokeStyle = st.accent; ctx.lineWidth = 3; ctx.beginPath(); ctx.roundRect(x, y, s, s, r); ctx.stroke();
    y += s + (vertical ? 90 : 70);
  } catch { y += 120; }
  ctx.direction = "rtl"; ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
  ctx.fillStyle = st.text; ctx.font = `700 ${vertical ? 104 : 78}px "${st.font}", serif`;
  ctx.fillText("יום ביומו", W / 2, y); y += vertical ? 95 : 72;
  const date = post.hebrew_date || "";
  if (date) { ctx.fillStyle = st.accent; ctx.font = `700 ${vertical ? 64 : 50}px "${st.font}", serif`; ctx.fillText(date, W / 2, y); y += vertical ? 60 : 40; }
  ctx.strokeStyle = alpha(st.accent, .6); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(W / 2 - 160, y); ctx.lineTo(W / 2 + 160, y); ctx.stroke();
  y += vertical ? 110 : 72;
  const p = parseText(post.text);
  // The status caption is short: its image shows the same program as the morning channel post.
  if (post.slot === "status_morning" && !p.items.length) { const m = RENDER_ENV.channelMorningText(); if (m) p.items = parseText(m).items; }
  const bottom = H - (vertical ? 210 : 140), maxW = W - 2 * M - 40;
  if (post.slot === "channel_evening") {
    ctx.fillStyle = st.accent; ctx.font = `700 46px "${st.bodyFont}", sans-serif`; ctx.fillText("מחשבה חסידית", W / 2, y); y += 66;
    let size = 40, lines;
    for (;;) { ctx.font = `400 ${size}px "${st.font}", serif`; lines = wrap(ctx, p.body || "", maxW); if (lines.length * size * 1.5 <= bottom - y - 70 || size <= 28) break; size -= 2; }
    const room = Math.floor((bottom - y - 70) / (size * 1.5));
    if (lines.length > room) { lines = lines.slice(0, Math.max(1, room)); lines[lines.length - 1] += " …"; }
    ctx.fillStyle = st.text;
    for (const l of lines) { ctx.fillText(l, W / 2, y); y += size * 1.5; }
    if (p.source) { ctx.fillStyle = st.accent; ctx.font = `400 30px "${st.bodyFont}", sans-serif`; for (const l of wrap(ctx, "— " + p.source, maxW).slice(0, 2)) { ctx.fillText(l, W / 2, Math.min(y + 30, bottom)); y += 42; } }
  } else {
    ctx.font = `400 ${vertical ? 46 : 38}px "${st.font}", serif`;
    const items = p.items.length ? p.items : wrap(ctx, p.body || p.header, maxW).map(l => ["", l]);
    if (vertical) { // centre heading + program in the tall format
      const need = 90 + items.length * (56 + 58 + 34);
      y = Math.max(y, y + (bottom - y - need) / 2);
    }
    ctx.textAlign = "center"; ctx.fillStyle = st.accent; ctx.font = `700 ${vertical ? 52 : 42}px "${st.bodyFont}", sans-serif`; ctx.fillText("שיעורי היום", W / 2, y); y += vertical ? 90 : 66;
    ctx.textAlign = "right"; const right = W - M - 20;
    for (const [k, v] of items) {
      if (y > bottom) break;
      if (k) { ctx.fillStyle = st.accent; ctx.font = `700 ${vertical ? 44 : 36}px "${st.bodyFont}", sans-serif`; ctx.fillText(k, right, y); y += vertical ? 56 : 46; }
      ctx.fillStyle = st.text; ctx.font = `400 ${vertical ? 46 : 38}px "${st.font}", serif`;
      for (const l of wrap(ctx, v, maxW).slice(0, 2)) { ctx.fillText(l, right, y); y += vertical ? 58 : 48; }
      y += vertical ? 34 : 20;
    }
    ctx.textAlign = "center";
  }
  ctx.direction = "ltr"; ctx.fillStyle = st.accent; ctx.font = `600 ${vertical ? 40 : 32}px "${st.bodyFont}", sans-serif`;
  ctx.fillText(new URL(RENDER_ENV.siteUrl()).host, W / 2, H - (vertical ? 110 : 80));
}
const toB64 = blob => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = ko; r.readAsDataURL(blob); });
const canvasJpeg = c => new Promise((ok, ko) => c.toBlob(b => b ? ok(b) : ko(new Error("jpeg")), "image/jpeg", .9));
