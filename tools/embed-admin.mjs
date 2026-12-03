// Embeds admin-src/whatsapp.html (+ the shared admin-src/render.js) into Pages Function modules (no build step on Cloudflare).
// Run after editing admin-src/:  node tools/embed-admin.mjs
import { readFileSync, writeFileSync } from "node:fs";
const render = readFileSync(new URL("../admin-src/render.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../admin-src/whatsapp.html", import.meta.url), "utf8");
if (!html.includes("/*@@RENDER_JS@@*/")) throw new Error("marker missing in whatsapp.html");
const page = html.replace("/*@@RENDER_JS@@*/", () => render);
const head = "// GENERATED from admin-src/ by tools/embed-admin.mjs — do not edit by hand.\n";
writeFileSync(new URL("../functions/admin/_whatsapp_page.js", import.meta.url), head + "export const PAGE = " + JSON.stringify(page) + ";\n");
writeFileSync(new URL("../functions/_wa_render_js.js", import.meta.url), head + "export const RENDER_JS = " + JSON.stringify(render) + ";\n");
console.log("ok", page.length, "chars page,", render.length, "chars render");
