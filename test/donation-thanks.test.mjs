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
 const ui = await readFile(new URL("../wall-ui.js", import.meta.url), "utf8");
 assert.match(wall, /Offene Pinnwand/);
 assert.doesNotMatch(wall, /Pinnwand teilen/);
 assert.match(wall, /id="wall-messages"/);
 assert.match(wall, /id="wall-edit-dialog"/);
 assert.match(ui, /noteText = element\("p", "wall-note-text", note\.message\)/);
 assert.match(ui, /byline = element\("span"/);
 assert.doesNotMatch(script, /id="wall-messages"/);
});

test("community wall supports private edit links, colors and accessible hearts", async () => {
 const ui = await readFile(new URL("../wall-ui.js", import.meta.url), "utf8");
 const entry = await readFile(new URL("../danke-spende.html", import.meta.url), "utf8");
 const api = await readFile(new URL("../netlify/wall/http.mjs", import.meta.url), "utf8");
 const migration = await readFile(new URL("../netlify/database/migrations/20261217143000_community_wall/migration.sql", import.meta.url), "utf8");
 assert.doesNotMatch(entry, /name="style"|name="font"|id="wall-publish"|wall-entry-preview/);
 assert.match(api, /randomNoteTheme/);
 assert.match(ui, /aria-pressed/);
 assert.match(ui, /#edit=/);
 assert.match(ui, /crypto\.randomUUID/);
 assert.match(api, /timingSafeEqual/);
 assert.match(api, /randomBytes\(32\)/);
 assert.match(api, /onConflictDoNothing/);
 assert.match(migration, /PRIMARY KEY \(message_id, voter_hash\)/);
});

test("public wall is compact, with no promotional elements and automatic loading", async () => {
 const wall = await readFile(new URL("../pinnwand.html", import.meta.url), "utf8");
 const ui = await readFile(new URL("../wall-ui.js", import.meta.url), "utf8");
 const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
 assert.match(wall, /Ein kleiner Ort für eure Gedanken/);
 assert.doesNotMatch(wall, /community-track-art|wall-board-invite|wall-more|wall-actions/);
 assert.match(wall, /id="wall-sentinel"/);
 assert.match(ui, /IntersectionObserver/);
 assert.match(ui, /gridRowEnd/);
 assert.match(styles, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});


test("thanks form asks only name, message and optional anonymity, with visible publication notice", async () => {
 const entry = await readFile(new URL("../danke-spende.html", import.meta.url), "utf8");
 const ui = await readFile(new URL("../wall-ui.js", import.meta.url), "utf8");
 const wall = await readFile(new URL("../pinnwand.html", import.meta.url), "utf8");
 const api = await readFile(new URL("../netlify/wall/http.mjs", import.meta.url), "utf8");
 assert.match(entry, /placeholder="Dein Vorname oder Wunschname"/);
 assert.match(entry, /Gipfeli!/);
 assert.match(entry, /name="name" maxlength="80" required/);
 assert.match(entry, /name="message"/);
 assert.match(entry, /name="anonymous"/);
 assert.match(entry, /Mit dem Abschicken wird deine Botschaft öffentlich/);
 assert.doesNotMatch(entry, /name="publish"|name="style"|name="font"|wall-entry-preview/);
 assert.doesNotMatch(wall, /wall-edit-style|wall-edit-font/);
 assert.match(ui, /nameField.disabled = checkbox.checked/);
 assert.match(ui, /nameField.required = !checkbox.checked/);
 assert.match(api, /randomNoteTheme/);
 assert.match(api, /\.\.\.content, \.\.\.randomNoteTheme\(\)/);
 assert.match(api, /\[null, "yes"\]\.includes\(fields\.get\("publish"\)\)/);
});
