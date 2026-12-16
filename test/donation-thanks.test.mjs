import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("donation personalisation is optional and separate from payment details", async () => {
  const donation = await readFile(new URL("../spenden.html", import.meta.url), "utf8");
  assert.match(donation, /id="donation-personal-name"[^>]*maxlength="80"/);
  assert.match(donation, /id="donation-personal-message"[^>]*maxlength="350"/);
  assert.match(donation, /donate\.raisenow\.io\/nsvqs/);
  assert.match(donation, /nur in diesem Browser gespeichert/);
  assert.doesNotMatch(donation, /id="donation-personal-name"[^>]*\brequired\b/);
});

test("personal thank-you is not a false payment receipt and never publishes the message", async () => {
  const thanks = await readFile(new URL("../danke-spende.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
  assert.match(thanks, /kein Zahlungsbeleg/);
  assert.match(thanks, /id="donation-thanks-message"/);
  assert.match(thanks, /name="robots" content="noindex, nofollow"/);
  assert.match(script, /sessionStorage\.getItem\(donationStorageKey\)/);
  assert.match(script, /sessionStorage\.removeItem\(donationStorageKey\)/);
  assert.match(script, /donation-thanks-message"\)\.textContent/);
});
