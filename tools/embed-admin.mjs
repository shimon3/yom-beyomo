// Embeds admin-src/whatsapp.html into a Pages Function module (no build step on Cloudflare).
// Run after editing the HTML:  node tools/embed-admin.mjs
import { readFileSync, writeFileSync } from "node:fs";
const html = readFileSync(new URL("../admin-src/whatsapp.html", import.meta.url), "utf8");
writeFileSync(new URL("../functions/admin/_whatsapp_page.js", import.meta.url),
  "// GENERATED from admin-src/whatsapp.html by tools/embed-admin.mjs — do not edit by hand.\nexport const PAGE = " + JSON.stringify(html) + ";\n");
console.log("ok", html.length, "chars");
