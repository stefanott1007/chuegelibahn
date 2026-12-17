import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { petitionSurveyAnswers, signatures } from "../db/schema.ts";
import { createSurveyHandler, surveyToken } from "../netlify/petition/survey.mjs";
import { surveyAttribute, syncSurveyAnswer } from "../netlify/petition/survey-brevo.mjs";
import { syncPendingSurveyAnswers } from "../netlify/petition/survey-delivery.mjs";

const origin = "https://waldspielwinti.example.test";
const secret = "test-only-survey-key";
const env = { BREVO_API_KEY: secret };
const production = { deploy: { context: "production", published: true }, ip: "203.0.113.1" };

async function database(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  const migrations = new URL("../netlify/database/migrations/", import.meta.url);
  for (const folder of (await readdir(migrations)).sort()) {
    await pg.exec(await readFile(new URL(`${folder}/migration.sql`, migrations), "utf8"));
  }
  return drizzle({ client: pg });
}
function request(token, question, answer, headers = {}) {
  return new Request(origin + "/api/petition-survey", {
    method: "POST", headers: { origin, accept: "application/json", ...headers },
    body: new URLSearchParams({ token, question, answer: JSON.stringify(answer) }),
  });
}

test("valid petition holder saves all five steps; skip updates only own answers", async (t) => {
  const db = await database(t);
  const [signed, another] = await db.insert(signatures).values([
    { email: "one@example.org", firstName: "Anna", lastName: "Müller", isTest: false },
    { email: "two@example.org", firstName: "Beni", lastName: "Meier", isTest: false },
  ]).returning();
  const token = surveyToken(signed.id, secret);
  const calls = [];
  const brevo = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith("/contacts/attributes")) return Response.json({ attributes: { normal: [] } });
    if (url.includes("/contacts/attributes/normal/")) return Response.json({}, { status: 201 });
    if (url.endsWith("/contacts")) return Response.json({}, { status: 201 });
    throw Error("Unexpected Brevo path");
  };
  const handler = createSurveyHandler(() => db, env, brevo);
  const pending = [];
  const liveWithJobs = { ...production, waitUntil: (job) => pending.push(job) };
  const entries = [
    ["wishes", ["natur-entdecken", "fantasie"]],
    ["children_relation", "eigene-kinder"],
    ["interests", ["natur-tiere", "spielideen"]],
    ["visit_interest", "ja"],
    ["donation_interest", "nein"],
  ];
  for (const [question, answer] of entries) {
    assert.equal((await handler(request(token, question, answer), liveWithJobs)).status, 200);
    await Promise.all(pending.splice(0));
  }
  let [row] = await db.select().from(petitionSurveyAnswers);
  assert.equal(row.signatureId, signed.id);
  assert.equal(JSON.parse(row.wishes)[0], "natur-entdecken");
  assert.equal(JSON.parse(row.donationInterest), "nein");
  assert.equal(calls.filter((call) => call.url.endsWith("/contacts")).length, 5);
  assert.ok(calls.every((call) => !call.url.endsWith("/contacts") || !JSON.parse(call.opts.body).listIds.includes(6)));
  assert.equal((await handler(request(token, "wishes", null), liveWithJobs)).status, 200);
  await Promise.all(pending.splice(0));
  [row] = await db.select().from(petitionSurveyAnswers);
  assert.equal(row.wishes, null);
  assert.equal((await db.select().from(petitionSurveyAnswers).where(eq(petitionSurveyAnswers.signatureId, another.id))).length, 0);
});

test("tampered, expired, invalid and foreign-origin answers do not save", async (t) => {
  const db = await database(t);
  const [person] = await db.insert(signatures).values({
    email: "three@example.org", firstName: "Anna", lastName: "Meier", isTest: false,
  }).returning();
  const token = surveyToken(person.id, secret);
  const handler = createSurveyHandler(() => db, env);
  assert.equal((await handler(request(token + "x", "wishes", ["fantasie"]), production)).status, 403);
  assert.equal((await handler(request(surveyToken(person.id, secret, Date.now() - 3 * 86400000), "wishes", ["fantasie"]), production)).status, 403);
  assert.equal((await handler(request(token, "wishes", ["unknown"]), production)).status, 400);
  assert.equal((await handler(request(token, "wishes", ["fantasie", "fantasie"]), production)).status, 400);
  assert.equal((await handler(request(token, "visit_interest", ["ja"]), production)).status, 400);
  assert.equal((await handler(request(token, "wishes", ["fantasie"], { origin: "https://evil.example.org" }), production)).status, 403);
  assert.equal((await db.select().from(petitionSurveyAnswers)).length, 0);
});

test("only successful new petition entries redirect to survey; final yes links to donation", async () => {
  const script = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const petition = await readFile(new URL("../netlify/petition/http.mjs", import.meta.url), "utf8");
  const survey = await readFile(new URL("../umfrage.html", import.meta.url), "utf8");
  assert.match(petition, /if \(inserted && env\.BREVO_API_KEY/);
  assert.match(script, /umfrage\.html\?token=/);
  assert.match(script, /answer === "ja" \? "spenden\.html" : "umfrage-danke\.html"/);
  assert.match(survey, /Frage 1 von 5/);
  assert.match(survey, /Frage überspringen/);
});

test("Brevo survey mapping uses human-readable fields and never subscribes to newsletter", async () => {
  assert.deepEqual(surveyAttribute("children_relation", "freunde-mit-kindern"), { WSW_BEZUG_KINDER: "Freunde mit Kindern" });
  assert.deepEqual(surveyAttribute("wishes", ["fantasie", "bewegen"]), {
    WSW_SPIEL_WUENSCHE: "Fantasie und eigene Abenteuer | Bewegen, Klettern und Balancieren",
  });
  const calls = [];
  const fetcher = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith("/contacts/attributes")) return Response.json({ attributes: { normal: [] } });
    if (url.includes("/contacts/attributes/normal/")) return Response.json({}, { status: 201 });
    if (url.endsWith("/contacts")) return Response.json({}, { status: 201 });
    throw Error("Unexpected Brevo path");
  };
  assert.equal(await syncSurveyAnswer(secret, "anna@example.org", "children_relation", "freunde-mit-kindern", fetcher), true);
  const save = calls.find((call) => call.url.endsWith("/contacts"));
  assert.deepEqual(JSON.parse(save.opts.body), {
    email: "anna@example.org", listIds: [5], updateEnabled: true,
    attributes: { WSW_BEZUG_KINDER: "Freunde mit Kindern" },
  });
});

test("Brevo outage keeps answers and scheduled retry syncs later", async (t) => {
  const db = await database(t);
  const [signed] = await db.insert(signatures).values({
    email: "retry@example.org", firstName: "Anna", lastName: "Müller", isTest: false,
  }).returning();
  const handler = createSurveyHandler(() => db, env, async () => Response.json({}, { status: 503 }));
  const pending = [];
  const response = await handler(request(surveyToken(signed.id, secret), "children_relation", "freunde-mit-kindern"), { ...production, waitUntil: (job) => pending.push(job) });
  assert.equal(response.status, 200);
  await Promise.all(pending);
  const [stored] = await db.select().from(petitionSurveyAnswers);
  assert.equal(JSON.parse(stored.childrenRelation), "freunde-mit-kindern");
  assert.equal(stored.brevoSyncedAt, null);
  const fetcher = async (url) => {
    if (url.endsWith("/contacts/attributes")) return Response.json({ attributes: { normal: [] } });
    if (url.includes("/contacts/attributes/normal/")) return Response.json({}, { status: 201 });
    if (url.endsWith("/contacts")) return Response.json({}, { status: 201 });
    throw Error("Unexpected Brevo URL");
  };
  assert.equal(await syncPendingSurveyAnswers(db, secret, fetcher), 1);
  const [synced] = await db.select().from(petitionSurveyAnswers);
  assert.ok(synced.brevoSyncedAt instanceof Date);
});
