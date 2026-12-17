import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("personal message is requested after the payment, not before it", async () => {
 const donation = await readFile(new URL("../spenden.html", import.meta.url), "utf8");
 const entry = await readFile(new URL("../danke-spende.html", import.meta.url), "utf8");
 assert.match(donation, /donate\.raisenow\.io\/nsvqs/);
 assert.doesNotMatch(donation, /donation-personal-name/);
 assert.match(entry, /Möchtest du noch eine Botschaft für die Pinnwand hinterlassen\?/);
 assert.match(entry, /Meine Botschaft anonym veröffentlichen/);
 assert.match(entry, /id="wall-form"/);
});

test("public wall outputs user messages as text, not HTML", async () => {
 const wall = await readFile(new URL("../pinnwand.html", import.meta.url), "utf8");
 const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
 assert.match(wall, /Danke für deine Unterstützung<\/h1>/);
 assert.match(wall, /Auf WhatsApp teilen/);
 assert.doesNotMatch(wall, /Chügelibahn unterstützen/);
 assert.match(wall, /id="wall-messages"/);
 assert.match(script, /text\.textContent =/);
 assert.match(script, /byline\.textContent =/);
});
