#!/usr/bin/env python3
"""Generates n8n/yom-beyomo-whatsapp-manager.json (importable n8n workflow).
Run: python3 tools/build-n8n-workflow.py
Secrets are NOT in the file: three n8n credentials (Header Auth) + one Telegram credential are selected after import."""
import json, uuid, pathlib

WORKER = {"id": "", "name": "Yom Beyomo Worker"}          # Authorization: Bearer <WA_N8N_SECRET>
EVO = {"id": "", "name": "Evolution API key"}              # apikey: <Evolution key>
N8NAPI = {"id": "", "name": "n8n API key"}                 # X-N8N-API-KEY: <n8n API key>
TG = {"id": "", "name": "Telegram account"}                # Telegram bot (reminders + results to the admin)

nodes, conns = [], {}
def node(name, type_, ver, params, pos, **extra):
    n = {"parameters": params, "id": str(uuid.uuid5(uuid.NAMESPACE_URL, "yb-wa/" + name)), "name": name,
         "type": type_, "typeVersion": ver, "position": pos}
    n.update(extra); nodes.append(n); return name
def link(a, b, out=0):
    conns.setdefault(a, {"main": []})
    while len(conns[a]["main"]) <= out: conns[a]["main"].append([])
    conns[a]["main"][out].append({"node": b, "type": "main", "index": 0})
def code(name, js, pos, mode="runOnceForAllItems", **extra):
    return node(name, "n8n-nodes-base.code", 2, {"mode": mode, "jsCode": js}, pos, **extra)
def http(name, method, url, pos, cred=None, body=None, full=False, never_error=False, timeout=20000, **extra):
    p = {"method": method, "url": url, "options": {"timeout": timeout}}
    if cred:
        p.update({"authentication": "genericCredentialType", "genericAuthType": "httpHeaderAuth"})
        extra["credentials"] = {"httpHeaderAuth": cred}
    if body is not None:
        p.update({"sendBody": True, "specifyBody": "json", "jsonBody": body})
    if full or never_error:
        p["options"]["response"] = {"response": {"fullResponse": full, "neverError": never_error}}
    return node(name, "n8n-nodes-base.httpRequest", 4.2, p, pos, **extra)
def telegram_photo(name, pos):
    # Photo of the server-rendered draft + ✅ Publier / ❌ Annuler (handled by the "Telegram approvals" workflow) + 🔗 page.
    btn = lambda text, **f: {"text": text, "additionalFields": f}
    p = {"operation": "sendPhoto", "chatId": "={{ $json.chat_id }}", "file": "={{ $json.photo }}",
         "replyMarkup": "inlineKeyboard",
         "inlineKeyboard": {"rows": [
             {"row": {"buttons": [btn("✅ Publier", callback_data="={{ 'wa:a:' + $json.id + ':' + $json.version }}"),
                                  btn("❌ Annuler", callback_data="={{ 'wa:c:' + $json.id + ':' + $json.version }}")]}},
             {"row": {"buttons": [btn("🔗 Voir / modifier", url="={{ $json.url }}")]}}]},
         "additionalFields": {"caption": "={{ $json.caption }}", "appendAttribution": False}}
    return node(name, "n8n-nodes-base.telegram", 1.2, p, pos, credentials={"telegramApi": TG}, onError="continueRegularOutput")
def telegram(name, pos, button=None):
    p = {"chatId": "={{ $json.chat_id }}", "text": "={{ $json.text }}",
         "additionalFields": {"appendAttribution": False, "disable_web_page_preview": True}}
    if button:
        p.update({"replyMarkup": "inlineKeyboard",
                  "inlineKeyboard": {"rows": [{"row": {"buttons": [{"text": button, "additionalFields": {"url": "={{ $json.url }}"}}]}}]}})
    # A Telegram failure must never block or change a WhatsApp publication.
    return node(name, "n8n-nodes-base.telegram", 1.2, p, pos, credentials={"telegramApi": TG}, onError="continueRegularOutput")
def schedule(name, rule, pos):
    return node(name, "n8n-nodes-base.scheduleTrigger", 1.2, {"rule": {"interval": [rule]}}, pos)

C = "$('Config').first().json"
SITE = "={{ " + C + ".SITE }}"

# ---------- triggers ----------
schedule("Every 5 minutes", {"field": "minutes", "minutesInterval": 5}, [0, 0])
schedule("Daily 20:00 — prepare tomorrow", {"field": "cronExpression", "expression": "0 20 * * *"}, [0, 200])
schedule("Daily 06:00 — probe Evolution + old triggers", {"field": "cronExpression", "expression": "0 6 * * *"}, [0, 400])
node("Manual run — probe", "n8n-nodes-base.manualTrigger", 1, {}, [0, 600])
schedule("Daily 07:00 — last reminder", {"field": "cronExpression", "expression": "0 7 * * *"}, [0, 800])

code("Config", r"""// ✏️ The only node to edit after import (no secrets here: they are in the 3 credentials).
return [{ json: {
  SITE: "https://yombeyomo.com",                 // Cloudflare Pages site (Worker API)
  EVO_URL: "http://evolution:8080",              // Evolution API, internal Docker network (stack_default)
  INSTANCE: "samuel",                             // Evolution instance name
  CHANNEL_JID: "",                                // e.g. 120363000000000000@newsletter (only used in auto channel mode)
  ADMIN_NUMBER: "972587967455",                   // your own number: manual-assisted reminders + status test audience
  STATUS_TEST_ONLY: true,                         // true = status visible only to ADMIN_NUMBER. Set false after a successful test.
  NEWSLETTER_VERIFIED: false,                     // set true ONLY after a manual test post to the channel through Evolution succeeded
  N8N_URL: "http://localhost:5678",               // this n8n, for listing / deactivating old workflows
  BROWSERLESS_URL: "http://browserless:3000",     // headless Chrome next to n8n (draws the image for the Telegram ✅ Publier button). Empty = link only.
  BROWSERLESS_TOKEN: "",                          // browserless TOKEN, if you set one
  TELEGRAM_CHAT_ID: "287755938",                  // your Telegram chat id: reminders (20:00 + 07:00), results, expirations. Empty = no Telegram.
} }];""", [220, 300])
for t in ["Every 5 minutes", "Daily 20:00 — prepare tomorrow", "Daily 06:00 — probe Evolution + old triggers", "Manual run — probe", "Daily 07:00 — last reminder"]:
    link(t, "Config")

code("Which trigger", r"""const route = $('Every 5 minutes').isExecuted ? 'send'
  : $('Daily 20:00 — prepare tomorrow').isExecuted ? 'prepare'
  : $('Daily 07:00 — last reminder').isExecuted ? 'remind' : 'probe';
return [{ json: { route } }];""", [440, 300])
link("Config", "Which trigger")

def rule(key):
    return {"conditions": {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict"},
            "conditions": [{"leftValue": "={{ $json.route }}", "rightValue": key, "operator": {"type": "string", "operation": "equals"}}],
            "combinator": "and"}, "renameOutput": True, "outputKey": key}
node("Route", "n8n-nodes-base.switch", 3.2, {"rules": {"values": [rule("send"), rule("prepare"), rule("probe"), rule("remind")]}, "options": {}}, [660, 300])
link("Which trigger", "Route")

# ---------- send branch ----------
http("Worker: due", "GET", SITE + "/api/wa/n8n/due", [900, 0], cred=WORKER)
link("Route", "Worker: due", 0)
code("Split send", r"""const d = $input.first().json;
return (d.send || []).map(p => ({ json: p }));""", [1120, -100])
code("Split manual reminders", r"""const d = $input.first().json;
return (d.manual || []).map(p => ({ json: p }));""", [1120, 160])
link("Worker: due", "Split send"); link("Worker: due", "Split manual reminders")
code("Telegram: expired text", r"""// Posts that just missed their window (reported once by the Worker).
const cfg = $('Config').first().json;
if (!cfg.TELEGRAM_CHAT_ID) return [];
return ($input.first().json.expired || []).map(e => ({ json: { chat_id: String(cfg.TELEGRAM_CHAT_ID),
  text: '⚠️ Non publié — ' + e.label + ' (' + e.day + ')\nPas approuvé ou pas envoyé à temps : rien ne part en retard.' } }));""", [1120, 380])
link("Worker: due", "Telegram: expired text")
telegram("Telegram: notify", [1560, 380])
link("Telegram: expired text", "Telegram: notify")

http("Worker: claim", "POST", SITE + "/api/wa/n8n/claim", [1340, -100], cred=WORKER,
     body="={{ JSON.stringify({ id: $json.id }) }}", full=True, never_error=True)
link("Split send", "Worker: claim")
code("Keep claimed", r"""// Pair each claim answer with its post (same order). Only a 200 + token may be sent.
const posts = $('Split send').all();
return $input.all().map((it, i) => ({ json: { ...posts[i].json, claim: it.json.body || {}, claimStatus: it.json.statusCode } }))
  .filter(x => x.json.claimStatus === 200 && x.json.claim.ok && x.json.claim.token);""", [1560, -100])
link("Worker: claim", "Keep claimed")

srule = lambda key: {"conditions": {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict"},
        "conditions": [{"leftValue": "={{ $json.target }}", "rightValue": key, "operator": {"type": "string", "operation": "equals"}}],
        "combinator": "and"}, "renameOutput": True, "outputKey": key}
node("Status or channel", "n8n-nodes-base.switch", 3.2, {"rules": {"values": [srule("status"), srule("channel")]}, "options": {}}, [1780, -100])
link("Keep claimed", "Status or channel")

http("Evolution: sendStatus", "POST", "={{ " + C + ".EVO_URL }}/message/sendStatus/{{ " + C + ".INSTANCE }}", [2000, -200], cred=EVO,
     body="={{ JSON.stringify(Object.assign({ type: 'image', content: $json.media_url, caption: $json.text }, "
          + C + ".STATUS_TEST_ONLY ? { allContacts: false, statusJidList: [" + C + ".ADMIN_NUMBER + '@s.whatsapp.net'] } : { allContacts: true })) }}",
     full=True, never_error=True, timeout=60000, onError="continueRegularOutput", retryOnFail=False)
http("Evolution: sendMedia to channel", "POST", "={{ " + C + ".EVO_URL }}/message/sendMedia/{{ " + C + ".INSTANCE }}", [2000, 0], cred=EVO,
     body="={{ JSON.stringify({ number: " + C + ".CHANNEL_JID, mediatype: 'image', mimetype: 'image/jpeg', caption: $json.text, media: $json.media_url, fileName: $json.fileName }) }}",
     full=True, never_error=True, timeout=60000, onError="continueRegularOutput", retryOnFail=False)
link("Status or channel", "Evolution: sendStatus", 0); link("Status or channel", "Evolution: sendMedia to channel", 1)

OUTCOME = r"""// Map the Evolution answer to an outcome. Never retried automatically.
//  2xx with a message key → sent · 4xx → not_sent (refused before sending) · anything else → unknown (check WhatsApp).
const posts = $('Keep claimed').all().filter(p => p.json.target === '%s');
return $input.all().map((it, i) => {
  const r = it.json, p = posts[i].json, s = r.statusCode;
  const id = r.body && r.body.key && r.body.key.id;
  let outcome = 'unknown', error = null;
  if (s >= 200 && s < 300 && id) outcome = 'sent';
  else if (s >= 400 && s < 500) { outcome = 'not_sent'; error = 'Evolution HTTP ' + s + ': ' + JSON.stringify(r.body).slice(0, 500); }
  else error = r.error ? String(r.error.message || r.error).slice(0, 500) : 'Evolution HTTP ' + s + ' ' + JSON.stringify(r.body || '').slice(0, 300);
  return { json: { id: p.id, token: p.claim.token, outcome, message_id: id || null, error } };
});"""
code("Outcome (status)", OUTCOME % "status", [2220, -200])
code("Outcome (channel)", OUTCOME % "channel", [2220, 0])
link("Evolution: sendStatus", "Outcome (status)"); link("Evolution: sendMedia to channel", "Outcome (channel)")
http("Worker: result (status)", "POST", SITE + "/api/wa/n8n/result", [2440, -200], cred=WORKER, body="={{ JSON.stringify($json) }}")
http("Worker: result (channel)", "POST", SITE + "/api/wa/n8n/result", [2440, 0], cred=WORKER, body="={{ JSON.stringify($json) }}")
link("Outcome (status)", "Worker: result (status)"); link("Outcome (channel)", "Worker: result (channel)")
code("Telegram: result text", r"""const cfg = $('Config').first().json;
if (!cfg.TELEGRAM_CHAT_ID) return [];
return $input.all().map(it => { const o = it.json;
  const t = o.outcome === 'sent' ? '✅ Statut WhatsApp publié'
    : o.outcome === 'not_sent' ? '❌ Statut non publié (refusé par Evolution)\n' + (o.error || '')
    : '⚠️ Statut : résultat incertain — vérifie sur WhatsApp, puis confirme dans la page admin\n' + (o.error || '');
  return { json: { chat_id: String(cfg.TELEGRAM_CHAT_ID), text: t.slice(0, 1000) } }; });""", [2440, -400])
link("Outcome (status)", "Telegram: result text")
link("Telegram: result text", "Telegram: notify")

# manual-assisted reminder: the image + text to the admin's own WhatsApp, ready to forward to the channel
http("Evolution: reminder to admin", "POST", "={{ " + C + ".EVO_URL }}/message/sendMedia/{{ " + C + ".INSTANCE }}", [1340, 160], cred=EVO,
     body="={{ JSON.stringify({ number: " + C + ".ADMIN_NUMBER, mediatype: 'image', mimetype: 'image/jpeg', media: $json.media_url, fileName: $json.fileName, caption: '📌 לפרסום ידני בערוץ' + ($json.channel_link ? ' (' + $json.channel_link + ')' : '') + ':\\n\\n' + $json.text }) }}",
     full=True, never_error=True, timeout=60000, onError="continueRegularOutput")
link("Split manual reminders", "Evolution: reminder to admin")
code("Reminder delivered?", r"""const posts = $('Split manual reminders').all();
return $input.all().map((it, i) => ({ json: { id: posts[i].json.id, ok: it.json.statusCode >= 200 && it.json.statusCode < 300 } })).filter(x => x.json.ok);""", [1560, 160])
link("Evolution: reminder to admin", "Reminder delivered?")
http("Worker: reminded", "POST", SITE + "/api/wa/n8n/reminded", [1780, 160], cred=WORKER, body="={{ JSON.stringify({ id: $json.id }) }}")
link("Reminder delivered?", "Worker: reminded")

# ---------- prepare branch ----------
http("Worker: prepare tomorrow", "POST", SITE + "/api/wa/n8n/prepare", [900, 340], cred=WORKER, body="{}")
link("Route", "Worker: prepare tomorrow", 1)

# ---------- Telegram reminders: 20:00 (drafts of tomorrow) and 07:00 (still not approved today) ----------
# Approval stays in the admin page (the image is rendered there): the button opens the post to review, one tap approves.
http("Worker: pending (tomorrow)", "GET", SITE + "/api/wa/n8n/pending?for=tomorrow", [1120, 340], cred=WORKER)
link("Worker: prepare tomorrow", "Worker: pending (tomorrow)")
http("Worker: pending (today)", "GET", SITE + "/api/wa/n8n/pending?for=today", [900, 460], cred=WORKER)
link("Route", "Worker: pending (today)", 3)
code("Telegram: pending items", r"""// quiet = Shabbat / Yom Tov now (or calendar unreadable): send nothing.
const cfg = $('Config').first().json;
if (!cfg.TELEGRAM_CHAT_ID) return [];
const out = [];
for (const it of $input.all()) {
  const d = it.json;
  if (d.quiet) continue;
  for (const p of d.items || []) out.push({ json: { ...p, for: d.for, day: d.day } });
}
return out;""", [1340, 400])
link("Worker: pending (tomorrow)", "Telegram: pending items"); link("Worker: pending (today)", "Telegram: pending items")
RENDER_FN = """export default async function ({ page, context }) {
  await page.setBypassCSP(true);
  await page.setViewport({ width: 1200, height: 2000, deviceScaleFactor: 1 });
  await page.goto(context.url, { waitUntil: 'networkidle2', timeout: 45000 });
  await page.waitForSelector('body[data-done]', { timeout: 45000 });
  const done = await page.$eval('body', b => b.dataset.done);
  return { data: { done }, type: 'application/json' };
}"""
http("Browserless: render image", "POST",
     "={{ " + C + ".BROWSERLESS_URL }}/function{{ " + C + ".BROWSERLESS_TOKEN ? '?token=' + " + C + ".BROWSERLESS_TOKEN : '' }}", [1560, 400],
     body="={{ JSON.stringify({ code: " + json.dumps(RENDER_FN) + ", context: { url: $json.render_url } }) }}",
     full=True, never_error=True, timeout=90000, onError="continueRegularOutput")
link("Telegram: pending items", "Browserless: render image")
code("Telegram: approval card", r"""// Image rendered → photo with ✅ Publier / ❌ Annuler. Otherwise → text with the link (approve in the page).
const cfg = $('Config').first().json, items = $('Telegram: pending items').all();
return $input.all().map((it, i) => {
  const p = items[i].json, r = it.json;
  const done = r.body && (r.body.done || (r.body.data && r.body.data.done));
  const head = p.for === 'today' ? '⏰ Dernier rappel — pas encore approuvé' : '📿 Prêt pour demain';
  const body = String(p.text || '');
  const short = (n) => body.length > n ? body.slice(0, n) + '…' : body;
  const base = { chat_id: String(cfg.TELEGRAM_CHAT_ID), url: p.approve_url, id: p.id, version: p.version };
  if (cfg.BROWSERLESS_URL && done === 'ok')
    return { json: { ...base, mode: 'photo', photo: p.preview_url,
      caption: head + '\n' + p.label + ' · ' + (p.hebrew_date || p.day) + ' · ' + p.time + '\n\n' + short(650)
        + '\n\n✅ Publier = approuvé, envoi automatique à ' + p.time + '.' } };
  return { json: { ...base, mode: 'text',
    text: head + '\n' + p.label + ' · ' + (p.hebrew_date || p.day) + ' · ' + p.time + '\n\n' + short(700)
      + '\n\n👉 Vérifie et approuve avant ' + p.time + ', sinon rien ne sera publié.'
      + (cfg.BROWSERLESS_URL ? '\n(image non générée : ' + String(done || r.statusCode || 'erreur') + ')' : '') } };
});""", [1780, 400])
link("Browserless: render image", "Telegram: approval card")
mrule = lambda key: {"conditions": {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict"},
        "conditions": [{"leftValue": "={{ $json.mode }}", "rightValue": key, "operator": {"type": "string", "operation": "equals"}}],
        "combinator": "and"}, "renameOutput": True, "outputKey": key}
node("Photo or text", "n8n-nodes-base.switch", 3.2, {"rules": {"values": [mrule("photo"), mrule("text")]}, "options": {}}, [2000, 400])
link("Telegram: approval card", "Photo or text")
telegram_photo("Telegram: photo + buttons", [2220, 340])
telegram("Telegram: reminder", [2220, 480], button="✅ Vérifier et approuver")
link("Photo or text", "Telegram: photo + buttons", 0); link("Photo or text", "Telegram: reminder", 1)

# ---------- probe branch: real capabilities of the installed Evolution API ----------
http("Evolution: GET / (version)", "GET", "={{ " + C + ".EVO_URL }}/", [900, 600], full=True, never_error=True, onError="continueRegularOutput")
link("Route", "Evolution: GET / (version)", 2)
http("Evolution: connectionState", "GET", "={{ " + C + ".EVO_URL }}/instance/connectionState/{{ " + C + ".INSTANCE }}", [1120, 600], cred=EVO, full=True, never_error=True, onError="continueRegularOutput")
link("Evolution: GET / (version)", "Evolution: connectionState")
# /chat/findChannels exists only in builds that include PR #2296 (merged into develop, Dec 2025). 404 = not supported.
http("Evolution: probe findChannels", "POST", "={{ " + C + ".EVO_URL }}/chat/findChannels/{{ " + C + ".INSTANCE }}", [1340, 600], cred=EVO, body="{}", full=True, never_error=True, onError="continueRegularOutput")
link("Evolution: connectionState", "Evolution: probe findChannels")
code("Build capabilities", r"""const cfg = $('Config').first().json;
const root = $('Evolution: GET / (version)').first().json, conn = $('Evolution: connectionState').first().json, ch = $input.first().json;
const fc = ch.statusCode >= 200 && ch.statusCode < 300 ? 'available' : ch.statusCode === 404 ? '404 — not in this version' : 'HTTP ' + (ch.statusCode || 'error');
return [{ json: {
  evolution_reachable: root.statusCode === 200,
  evolution_version: (root.body && root.body.version) || 'unknown',
  instance: cfg.INSTANCE,
  connection_state: (conn.body && conn.body.instance && conn.body.instance.state) || ('HTTP ' + conn.statusCode),
  send_text: 'documented: POST /message/sendText', send_media: 'documented: POST /message/sendMedia',
  send_status: cfg.STATUS_TEST_ONLY ? 'documented: POST /message/sendStatus — test mode (admin only)' : 'documented: POST /message/sendStatus',
  find_channels: fc,
  // "verified" only when you confirmed a real test post to the channel. Never inferred automatically.
  newsletter_send: cfg.NEWSLETTER_VERIFIED && fc === 'available' ? 'verified' : (fc === 'available' ? 'untested' : 'unsupported'),
  notes: 'probe ' + new Date().toISOString(),
} }];""", [1560, 600])
link("Evolution: probe findChannels", "Build capabilities")
http("Worker: capabilities", "POST", SITE + "/api/wa/n8n/capabilities", [1780, 600], cred=WORKER, body="={{ JSON.stringify($json) }}")
link("Build capabilities", "Worker: capabilities")

# old triggers: list only; deactivate only what the admin requested in the UI
http("n8n: active workflows", "GET", "={{ " + C + ".N8N_URL }}/api/v1/workflows?active=true&limit=250", [2000, 600], cred=N8NAPI, onError="continueRegularOutput")
link("Worker: capabilities", "n8n: active workflows")
code("Find WhatsApp-related", r"""const self = $workflow.id;
const list = ($input.first().json.data || []).filter(w => String(w.id) !== String(self));
const re = /whatsapp|evolution|sendText|sendMedia|sendStatus|wa\.me|@newsletter|status@broadcast/i;
const workflows = list.filter(w => re.test(JSON.stringify(w.nodes || []))).map(w => {
  const triggers = (w.nodes || []).filter(n => /trigger|cron|schedule|webhook/i.test(n.type)).map(n => n.type.replace('n8n-nodes-base.', ''));
  return { id: String(w.id), name: w.name, active: !!w.active, detail: 'triggers: ' + (triggers.join(', ') || 'none') };
});
return [{ json: { workflows } }];""", [2220, 600])
link("n8n: active workflows", "Find WhatsApp-related")
http("Worker: report old triggers", "POST", SITE + "/api/wa/n8n/legacy", [2440, 600], cred=WORKER, body="={{ JSON.stringify($json) }}")
link("Find WhatsApp-related", "Worker: report old triggers")
http("Worker: requested deactivations", "GET", SITE + "/api/wa/n8n/legacy-actions", [2660, 600], cred=WORKER)
link("Worker: report old triggers", "Worker: requested deactivations")
code("Split deactivations", r"""return ($input.first().json.actions || []).map(a => ({ json: a }));""", [2880, 600])
link("Worker: requested deactivations", "Split deactivations")
http("n8n: deactivate workflow", "POST", "={{ " + C + ".N8N_URL }}/api/v1/workflows/{{ $json.workflowId }}/deactivate", [3100, 600], cred=N8NAPI, full=True, never_error=True, onError="continueRegularOutput")
link("Split deactivations", "n8n: deactivate workflow")
code("Ack", r"""const acts = $('Split deactivations').all();
return $input.all().map((it, i) => ({ json: { id: acts[i].json.workflowId, ok: it.json.statusCode >= 200 && it.json.statusCode < 300, error: it.json.statusCode >= 300 ? 'HTTP ' + it.json.statusCode : null } }));""", [3320, 600])
link("n8n: deactivate workflow", "Ack")
http("Worker: ack", "POST", SITE + "/api/wa/n8n/legacy-ack", [3540, 600], cred=WORKER, body="={{ JSON.stringify($json) }}")
link("Ack", "Worker: ack")

wf = {"name": "Yom Beyomo — WhatsApp Manager", "nodes": nodes, "connections": conns, "active": False,
      "settings": {"executionOrder": "v1", "timezone": "Asia/Jerusalem", "saveDataErrorExecution": "all", "saveDataSuccessExecution": "none"},
      "pinData": {}, "meta": {"templateCredsSetupCompleted": False}, "tags": []}
out = pathlib.Path(__file__).resolve().parent.parent / "n8n" / "yom-beyomo-whatsapp-manager.json"
out.write_text(json.dumps(wf, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ok", len(nodes), "nodes →", out)

# ================= second workflow: Telegram buttons (✅ Publier / ❌ Annuler) =================
nodes, conns = [], {}
node("Telegram: button clicked", "n8n-nodes-base.telegramTrigger", 1.2, {"updates": ["callback_query"], "additionalFields": {}}, [0, 0],
     credentials={"telegramApi": TG}, webhookId=str(uuid.uuid5(uuid.NAMESPACE_URL, "yb-wa/telegram-approvals")))
code("Check and parse", r"""// ✏️ Same values as the Config node of the WhatsApp Manager.
const SITE = "https://yombeyomo.com", ADMIN_CHAT_ID = "287755938";
const q = $input.first().json.callback_query;
if (!q) return [];
const m = /^wa:(a|c):(\d+):(\d+)$/.exec(String(q.data || ''));
const allowed = String(q.from && q.from.id) === ADMIN_CHAT_ID;   // only the admin's own Telegram account
return [{ json: { query_id: q.id, chat_id: String(q.message && q.message.chat && q.message.chat.id || ADMIN_CHAT_ID), site: SITE,
  ok: !!(m && allowed), reason: !allowed ? 'Non autorisé.' : !m ? 'Bouton inconnu.' : null,
  // not allowed → 'noop' (404 on the Worker): nothing can be approved or cancelled
  route: m && allowed ? (m[1] === 'a' ? 'approve' : 'cancel') : 'noop', id: m ? Number(m[2]) : null, version: m ? Number(m[3]) : null } }];""", [220, 0])
link("Telegram: button clicked", "Check and parse")
http("Worker: approve / cancel", "POST", "={{ $json.site }}/api/wa/n8n/{{ $json.route }}", [440, 0], cred=WORKER,
     body="={{ JSON.stringify({ id: $json.id, version: $json.version }) }}", full=True, never_error=True, onError="continueRegularOutput")
link("Check and parse", "Worker: approve / cancel")
code("Answer", r"""const q = $('Check and parse').first().json, r = $input.first().json || {}, b = r.body || {};
let text;
if (!q.ok) text = '⛔ ' + q.reason;
else if (b.ok && q.route === 'approve') text = '✅ Approuvé : ' + b.label + ' partira à ' + b.time + ' (' + b.day + ').';
else if (b.ok) text = '❌ Annulé : ' + b.label + ' (' + b.day + ') ne sera pas publié.';
else text = '⚠️ ' + (b.message || ('Erreur ' + (r.statusCode || '')));
return [{ json: { query_id: q.query_id, chat_id: q.chat_id, text: text.slice(0, 190), full: text } }];""", [660, 0])
link("Worker: approve / cancel", "Answer")
node("Telegram: answer button", "n8n-nodes-base.telegram", 1.2,
     {"resource": "callback", "queryId": "={{ $json.query_id }}", "additionalFields": {"text": "={{ $json.text }}"}}, [880, -80],
     credentials={"telegramApi": TG}, onError="continueRegularOutput")
node("Telegram: confirmation", "n8n-nodes-base.telegram", 1.2,
     {"chatId": "={{ $json.chat_id }}", "text": "={{ $json.full }}", "additionalFields": {"appendAttribution": False}}, [880, 80],
     credentials={"telegramApi": TG}, onError="continueRegularOutput")
link("Answer", "Telegram: answer button"); link("Answer", "Telegram: confirmation")
wf2 = {"name": "Yom Beyomo — Telegram approvals", "nodes": nodes, "connections": conns, "active": False,
       "settings": {"executionOrder": "v1", "timezone": "Asia/Jerusalem", "saveDataErrorExecution": "all", "saveDataSuccessExecution": "all"},
       "pinData": {}, "meta": {"templateCredsSetupCompleted": False}, "tags": []}
out2 = out.parent / "yom-beyomo-telegram-approvals.json"
out2.write_text(json.dumps(wf2, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("ok", len(nodes), "nodes →", out2)
