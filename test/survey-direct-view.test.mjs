import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("survey opens with an emotional image, nature headline and question 1", async () => {
  const html = await readFile(new URL("../umfrage.html", import.meta.url), "utf8");
  assert.match(html, /<section class="survey-hero"/);
  assert.match(html, /bilder\/walcheweiher-feuerstelle\.png/);
  assert.match(html, /Natur spielerisch entdecken/);
  assert.match(html, /Hilf uns mit ein paar kurzen Fragen/);
  assert.match(html, /Frage 1 von 5/);
  assert.match(html, /Was wünschst du dir für Kinder in Winterthur\?/);
  assert.doesNotMatch(html, /Merci für deine Unterschrift|Die Umfrage ist freiwillig|Deine Unterschrift haben wir bereits erhalten/);
});

test("a direct link shows all question options but does not store anonymous preview responses", async () => {
  const js = await readFile(new URL("../script.js", import.meta.url), "utf8");
  assert.doesNotMatch(js.slice(js.indexOf('const surveyForm'), js.indexOf('const newsletterForm')), /surveyForm\.hidden = true/);
  assert.match(js, /if \(token\) \{\s*const response = await fetch\("\/api\/petition-survey"/);
  assert.match(js, /renderStep\(\);/);
  assert.match(js, /answer === "ja" \? "spenden\.html" : "umfrage-danke\.html"/);
});

test("single-choice questions advance on selection; relationship options match the approved wording", async () => {
  const js = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const api = await readFile(new URL("../netlify/petition/survey.mjs", import.meta.url), "utf8");
  const css = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(js, /\["freunde-mit-kindern", "Ich habe Freunde mit Kindern"\]/);
  assert.doesNotMatch(js, /\["privat", "Ich verbringe privat Zeit mit Kindern"\]/);
  assert.match(js, /next\.hidden = !question\.multi/);
  assert.match(js, /!questions\[step\]\.multi && event\.target\.matches/);
  assert.match(api, /"freunde-mit-kindern"/);
  assert.doesNotMatch(api, /"privat"/);
  assert.match(css, /#survey-next\[hidden\] \{ display: none; \}/);
});
