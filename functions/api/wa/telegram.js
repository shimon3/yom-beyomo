/* POST /api/wa/telegram — Telegram webhook of the admin's bot (✅ Publier / ❌ Annuler buttons).
   Authenticated by the secret_token Telegram sends back (X-Telegram-Bot-Api-Secret-Token = TG_WEBHOOK_SECRET),
   and only clicks from the admin's own Telegram account (TG_ADMIN_CHAT_ID) are acted upon. Fail-closed. */
import { readJson, safeEqual, approveFromTelegram, cancelFromTelegram, telegramApi } from "../../_wa.js";

const ok = () => new Response("ok", { headers: { "cache-control": "no-store" } });

export async function onRequestPost({ request, env }) {
  const secret = String(env.TG_WEBHOOK_SECRET || "");
  if (secret.length < 32 || !safeEqual(request.headers.get("x-telegram-bot-api-secret-token") || "", secret))
    return new Response("forbidden", { status: 403 });
  if (!env.DB) return new Response("no-db", { status: 503 });
  const u = await readJson(request, 100000);
  const q = u && u.callback_query;
  if (!q) return ok();
  const admin = String(env.TG_ADMIN_CHAT_ID || "");
  const allowed = /^\d+$/.test(admin) && String(q.from && q.from.id) === admin;
  const m = /^wa:(a|c):(\d+):(\d+)$/.exec(String(q.data || ""));
  let text, done = false;
  if (!allowed) text = "⛔ Non autorisé.";
  else if (!m) text = "Bouton inconnu.";
  else {
    const r = m[1] === "a" ? await approveFromTelegram(env, Number(m[2]), Number(m[3])) : await cancelFromTelegram(env, Number(m[2]), Number(m[3]));
    const b = r.body;
    done = !!b.ok;
    text = b.ok
      ? (m[1] === "a" ? `✅ Approuvé : ${b.label} partira à ${b.time} (${b.day}).` : `❌ Annulé : ${b.label} (${b.day}) ne sera pas publié.`)
      : "⚠️ " + (b.message || "Erreur");
  }
  await telegramApi(env, "answerCallbackQuery", { callback_query_id: q.id, text: text.slice(0, 190) });
  if (allowed && q.message && q.message.chat) {
    const chat_id = q.message.chat.id, message_id = q.message.message_id;
    // Once handled, the ✅ / ❌ buttons disappear (only the link stays) so nothing can be clicked twice.
    if (done) {
      const link = ((q.message.reply_markup || {}).inline_keyboard || []).flat().filter(b => b.url);
      await telegramApi(env, "editMessageReplyMarkup", { chat_id, message_id, reply_markup: { inline_keyboard: link.length ? [link] : [] } });
    }
    await telegramApi(env, "sendMessage", { chat_id, text, reply_parameters: { message_id, allow_sending_without_reply: true } });
  }
  return ok();
}
