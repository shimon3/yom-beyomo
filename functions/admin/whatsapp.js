// /admin/whatsapp — WhatsApp Manager page. Cloudflare Access (WA_ACCESS_AUD), fail-closed, strict CSP with a per-request nonce.
import { requireWaAccess } from "../_access.js";
import { PAGE } from "./_whatsapp_page.js";

export async function onRequestGet({ request, env }) {
  const denied = await requireWaAccess(request, env);
  if (denied) return denied;
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/[^A-Za-z0-9]/g, "");
  return new Response(PAGE.replaceAll("__NONCE__", nonce), { headers: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "private, no-store",
    "content-security-policy": [
      "default-src 'none'", `script-src 'nonce-${nonce}'`, `style-src 'nonce-${nonce}' https://fonts.googleapis.com`,
      "font-src https://fonts.gstatic.com", "img-src 'self' blob: data:", "connect-src 'self'",
      "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'"].join("; "),
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow",
  } });
}
