/* GET /api/wa/media/:id?v=&exp=&sig= — image of a post, for Evolution API (approved) or Telegram (draft preview) to download.
   Only reachable with a short-lived HMAC signature issued to n8n; no key is ever in the URL. */
import { verifyMediaSig } from "../../../_wa.js";

export async function onRequestGet({ request, env, params }) {
  const url = new URL(request.url);
  const id = Number(params.id), v = Number(url.searchParams.get("v"));
  const deny = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });
  if (!env.DB || !Number.isInteger(id) || !Number.isInteger(v)) return deny();
  if (!(await verifyMediaSig(env, id, v, url.searchParams.get("exp"), url.searchParams.get("sig")))) return deny();
  const row = await env.DB.prepare(
    "SELECT m.mime, m.data FROM wa_media m JOIN wa_posts p ON p.id = m.post_id WHERE m.post_id = ?1 AND m.version = ?2 AND p.version = ?2 AND p.status IN ('draft','approved','sending','sent','manual_due','manual_done')")
    .bind(id, v).first();
  if (!row) return deny();
  // D1 may return BLOBs as ArrayBuffer or as an array of numbers depending on the runtime.
  const body = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data);
  return new Response(body, { headers: {
    "content-type": row.mime, "cache-control": "private, max-age=600", "x-robots-tag": "noindex",
    "x-content-type-options": "nosniff", "content-disposition": `inline; filename="yom-beyomo-${id}.jpg"` } });
}
