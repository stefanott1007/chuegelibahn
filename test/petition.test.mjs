import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { consents, jobs, signatures, whatsappConsents } from "../db/schema.ts";
import { checkBrevo } from "../netlify/petition/brevo-check.mjs";
import { confirmationMessage, deliverDueJobs, getBrevoConfig } from "../netlify/petition/brevo.mjs";
import { createPetitionHandler } from "../netlify/petition/http.mjs";
import { CONSENT_VERSION, CONSENT_WORDING, WHATSAPP_CONSENT_VERSION, WHATSAPP_CONSENT_WORDING } from "../netlify/petition/store.mjs";
import { config as serverConfig } from "../netlify/server/index.ts";

const origin = "https://waldspielwinti.example.test";
const endpoint = `${origin}/api/petition`;
const liveEnv = { PETITION_LIVE_ENABLED: "true", BREVO_API_KEY: "test-only-placeholder", BREVO_PETITION_LIST_ID: "5", BREVO_NEWSLETTER_LIST_ID: "6" };
const production = { context: "production", published: true };

// The stored opt-in evidence must match the current petition checkbox exactly.
assert.equal(CONSENT_WORDING, "Ja, ich möchte E-Mail-Updates zur Petition und ab und zu Tipps fürs Spielen draussen erhalten. Wenn ich meine Handynummer angebe, darf mich Waldspiel Winti einmalig per WhatsApp kontaktieren, um Danke zu sagen und mir den Petitionslink zum Teilen zu schicken.");
const preview = { context: "deploy-preview", published: false };
const data = { first: "Anna", last: "Müller", email: "anna@example.test", consent_version: CONSENT_VERSION, website: "" };

function pilotFixture() {
  const testers = ["one@example.org", "two@example.org"].map((email) => ({ email, code: randomBytes(32).toString("hex") }));
  const settings = { testers, expiresAt: new Date(Date.now() + 60_000).toISOString(), marketingReviewed: true };
  const env = { ...liveEnv, PETITION_LIVE_ENABLED: undefined, PETITION_PILOT_CONFIG: JSON.stringify(settings) };
  return { env, settings, testers };
}

function pilotSubmission(tester, fields = {}) {
  return post({ email: tester.email, pilot_code: tester.code, ...fields });
}

function post(fields = {}, options = {}) {
  return new Request(endpoint, {
    method: "POST",
    headers: { origin, accept: "application/json", ...options },
    body: new URLSearchParams({ ...data, ...fields }),
  });
}

async function database(t, beforeListMigration) {
  const postgres = new PGlite();
  t.after(() => postgres.close());
  const migrations = new URL("../netlify/database/migrations/", import.meta.url);
  const folders = (await readdir(migrations)).sort();
  const db = drizzle({ client: postgres });
  for (const folder of folders) {
    if (folder.endsWith("_add_petition_list_jobs")) await beforeListMigration?.(db);
    await postgres.exec(await readFile(new URL(`${folder}/migration.sql`, migrations), "utf8"));
  }
  return db;
}

test("migration backfills petition memberships without modifying existing consent or confirmations", async (t) => {
  let original;
  const db = await database(t, async (before) => {
    const [live, simulated] = await before.insert(signatures).values([
      { firstName: "Anna", lastName: "Müller", email: "already-signed@example.org", isTest: false },
      { firstName: "Beat", lastName: "Müller", email: "already-tested@example.test", isTest: true },
    ]).returning();
    const [consent] = await before.insert(consents).values({
      signatureId: live.id, grantedAt: live.signedAt, wording: "Unveränderter Originalwortlaut", version: "previous",
    }).returning();
    const existingJobs = await before.insert(jobs).values([
      { signatureId: live.id, kind: "confirmation", state: "accepted", attempts: 1 },
      { signatureId: live.id, kind: "newsletter", state: "accepted", attempts: 1 },
      { signatureId: simulated.id, kind: "confirmation", state: "simulated" },
    ]).returning();
    original = { live, simulated, consent, existingJobs };
  });

  const after = await db.select().from(jobs);
  for (const before of original.existingJobs) assert.deepEqual(after.find((job) => job.id === before.id), before);
  assert.equal(after.length, original.existingJobs.length + 2);
  const added = after.filter(({ kind }) => kind === "petition");
  assert.equal(added.find(({ signatureId }) => signatureId === original.live.id).state, "queued");
  assert.equal(added.find(({ signatureId }) => signatureId === original.simulated.id).state, "simulated");
  assert.deepEqual(await db.select().from(consents), [original.consent]);
  assert.equal((await db.select().from(signatures)).length, 2);
});

test("preview persists signatures and proof of opt-in without contacting Brevo", async (t) => {
  const db = await database(t);
  const forbidden = t.mock.fn(() => { throw new Error("Preview must not call Brevo"); });
  const handler = createPetitionHandler(() => db, liveEnv, forbidden);
  const context = { deploy: preview, ip: "192.0.2.1", waitUntil: forbidden };

  assert.equal((await handler(post(), context)).status, 200);
  const duplicate = await handler(post({ email: "ANNA@EXAMPLE.TEST", newsletter: "yes" }), context);
  assert.equal(duplicate.status, 200);
  const submissions = await Promise.all([
    handler(post({ email: "beat@example.test", newsletter: "yes" }), context),
    handler(post({ email: "BEAT@example.test", newsletter: "yes" }), context),
  ]);
  assert.ok(submissions.every((response) => response.status === 200));

  const rows = await db.select().from(signatures);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.signedAt instanceof Date && row.isTest));
  const [proof] = await db.select().from(consents);
  assert.equal(proof.signatureId, rows.find((row) => row.email === "beat@example.test").id);
  assert.equal(proof.version, CONSENT_VERSION);
  assert.equal(proof.wording, CONSENT_WORDING);
  assert.equal((await handler(post({ email: "beat@example.test" }), context)).status, 200);
  assert.deepEqual(await db.select().from(consents), [proof]);
  assert.deepEqual((await db.select().from(jobs)).map(({ kind, state }) => `${kind}:${state}`).sort(), [
    "confirmation:simulated", "confirmation:simulated", "newsletter:simulated", "petition:simulated", "petition:simulated",
  ]);
  assert.deepEqual(await (await handler(new Request(endpoint), context)).json(), { count: 2, mode: "preview" });
  assert.deepEqual(await (await handler(new Request(endpoint), { deploy: production })).json(), { count: 0, mode: "live" });
  await deliverDueJobs(db, getBrevoConfig(liveEnv), forbidden);
  assert.equal(forbidden.mock.callCount(), 0);
});

test("unpublished production, invalid submissions, honeypot and IP throttling fail closed", async (t) => {
  const db = await database(t);
  const handler = createPetitionHandler(() => db, liveEnv);
  const context = { deploy: preview, ip: "192.0.2.2" };
  assert.equal((await handler(post(), { deploy: { ...production, published: false } })).status, 503);
  assert.equal((await handler(post({}, { origin: "https://foreign.example.test" }), context)).status, 403);
  assert.equal((await handler(post({ email: "real-visitor@example.org" }), context)).status, 400);
  assert.equal((await handler(post({ website: "spam" }), context)).status, 400);
  assert.equal((await handler(post({ newsletter: "on" }), context)).status, 400);
  assert.equal((await handler(post({ consent_version: "obsolete" }), context)).status, 400);
  assert.equal((await handler(post({ first: " ".repeat(4200) }), context)).status, 400);
  for (let attempts = 0; attempts < 3; attempts++) assert.equal((await handler(post({ first: "" }), context)).status, 400);
  assert.equal((await handler(post(), context)).status, 429);
  assert.deepEqual(await db.select().from(signatures), []);

  const native = await handler(post({}, { accept: "text/html" }), { ...context, ip: "192.0.2.3" });
  assert.equal(native.status, 200);
  assert.match(native.headers.get("content-type"), /^text\/html/);
  assert.doesNotMatch(await native.text(), /Anna|Müller|anna@example\.test/);
});

test("production confirms once, adds every signer to the petition list and adds opt-ins to the newsletter", async (t) => {
  const db = await database(t);
  const fetcher = t.mock.fn(async (_url, _options) => new Response(null, { status: 201 }));
  const handler = createPetitionHandler(() => db, liveEnv, fetcher);
  const tasks = [];
  const context = { deploy: production, ip: "192.0.2.4", waitUntil: (task) => tasks.push(task) };
  assert.equal((await handler(post({ email: "one@example.org" }), context)).status, 200);
  assert.equal((await handler(post({ first: "Zoë & Léa", email: "two@example.org", newsletter: "yes" }), context)).status, 200);
  assert.equal((await handler(post({ first: "Beat", email: "ONE@example.org", newsletter: "yes" }), context)).status, 200);
  await Promise.all(tasks);
  await deliverDueJobs(db, getBrevoConfig(liveEnv), fetcher);

  const calls = fetcher.mock.calls.map(({ arguments: [url, options] }) => [new URL(url).pathname, JSON.parse(options.body)]);
  const confirmations = calls.filter(([path]) => path === "/v3/smtp/email").map(([, body]) => body);
  assert.deepEqual(confirmations.map((body) => body.messageVersions[0].to[0].email).sort(), ["one@example.org", "two@example.org"]);
  const withoutOptIn = confirmations.find((body) => body.messageVersions[0].to[0].email === "one@example.org");
  const withOptIn = confirmations.find((body) => body.messageVersions[0].to[0].email === "two@example.org");
  const commonCopy = [
    "Merci vielmal für deine Unterschrift. Schön, dass du dich für mehr naturnahe Spielmöglichkeiten in Winterthur einsetzt.",
    "Wie geht's jetzt weiter?",
    "Wir sammeln weiter Unterschriften. Unser Ziel sind 20’000 Stimmen. Damit möchten wir dem Stadtrat zeigen, dass sich viele Menschen mehr Platz zum Spielen und Entdecken draussen wünschen.",
    "Anschliessend möchten wir die Petition persönlich überreichen.",
  ];
  const optedInCopy = "Schön, dass du auch unsere E-Mail-Updates abonniert hast. Wir halten dich auf dem Laufenden, wie es mit der Petition weitergeht.";
  const noOptInCopy = "Das ist vorerst die letzte E-Mail, die du von uns erhältst. Möchtest du trotzdem erfahren, wie es mit der Petition weitergeht? Dann melde dich hier für unsere Neuigkeiten an.";
  const cta = "Ja, ich möchte auf dem Laufenden bleiben";
  const newsletterUrl = "https://waldspielwinti.ch/newsletter.html";
  const unsubscribeText = "Keine Updates mehr? Schreib uns an stefan@waldspielwinti.ch mit dem Betreff «Abmeldung Waldspiel Winti Updates».";
  const signoff = "Liebe Grüsse\nStefan";
  for (const body of confirmations) {
    assert.deepEqual(body.sender, { name: "Stefan – Waldspiel Winti", email: "stefan@waldspielwinti.ch" });
    assert.equal(body.subject, "Merci für deine Unterschrift");
    for (const paragraph of commonCopy) assert.ok(body.htmlContent.includes(paragraph));
    assert.ok(body.htmlContent.endsWith("<p>Liebe Grüsse<br>Stefan</p>"));
    assert.doesNotMatch(body.htmlContent, /<(?:img|svg|header)\b/i);
  }
  assert.equal(withoutOptIn.textContent, ["Hoi Anna", ...commonCopy, noOptInCopy, `${cta}: ${newsletterUrl}`, signoff].join("\n\n"));
  assert.equal(withOptIn.textContent, ["Hoi Zoë & Léa", ...commonCopy, optedInCopy, unsubscribeText, signoff].join("\n\n"));
  assert.ok(withoutOptIn.htmlContent.startsWith("<p>Hoi Anna</p>"));
  assert.ok(withOptIn.htmlContent.startsWith("<p>Hoi Zoë &amp; Léa</p>"));
  assert.ok(withoutOptIn.htmlContent.includes(noOptInCopy));
  assert.ok(!withoutOptIn.htmlContent.includes(optedInCopy));
  assert.ok(withoutOptIn.htmlContent.includes(`<a href="${newsletterUrl}">${cta}</a>`));
  assert.ok(withOptIn.htmlContent.includes(optedInCopy));
  assert.ok(!withOptIn.htmlContent.includes(noOptInCopy));
  assert.match(withOptIn.htmlContent, /mailto:stefan@waldspielwinti\.ch\?subject=Abmeldung%20Waldspiel%20Winti%20Updates/);
  assert.match(withOptIn.htmlContent, /Hier abmelden \(per E-Mail\)/);
  assert.doesNotMatch(withoutOptIn.htmlContent, /mailto:/i);
  const lowercase = confirmationMessage("test@example.org", "test-id", { firstName: "stefan", optIn: false });
  assert.match(lowercase.textContent, /^Hoi Stefan\n/);
  assert.notEqual(confirmations[0].headers.idempotencyKey, confirmations[1].headers.idempotencyKey);
  assert.deepEqual(calls.filter(([path]) => path === "/v3/contacts").map(([, body]) => body).sort((left, right) => (
    left.listIds[0] - right.listIds[0] || left.email.localeCompare(right.email)
  )), [
    { email: "one@example.org", listIds: [5], updateEnabled: true },
    { email: "two@example.org", listIds: [5], updateEnabled: true },
    { email: "two@example.org", listIds: [6], updateEnabled: true },
  ]);
  const membershipIndex = (list) => calls.findIndex(([path, body]) => path === "/v3/contacts" && body.email === "two@example.org" && body.listIds[0] === list);
  assert.ok(membershipIndex(5) < membershipIndex(6));
  assert.ok((await db.select().from(jobs)).every((job) => job.state === "accepted"));
  assert.deepEqual(await (await handler(new Request(endpoint), context)).json(), { count: 2, mode: "live" });
});

test("optional age group is validated and stored independently of newsletter consent", async (t) => {
  const db = await database(t);
  const handler = createPetitionHandler(() => db, liveEnv, t.mock.fn(() => new Response(null, { status: 201 })));
  const context = { deploy: preview, ip: "192.0.2.11", waitUntil: () => {} };
  assert.equal((await handler(post({ email: "young@example.test", age_group: "18-29" }), context)).status, 200);
  assert.equal((await handler(post({ email: "older@example.test" }), context)).status, 200);
  assert.equal((await handler(post({ email: "bad@example.test", age_group: "invalid" }), context)).status, 400);
  const rows = await db.select().from(signatures);
  assert.equal(rows.find((row) => row.email === "young@example.test").ageGroup, "18-29");
  assert.equal(rows.find((row) => row.email === "older@example.test").ageGroup, null);
  assert.equal((await db.select().from(consents)).length, 0);
});

test("WhatsApp consent saves a phone number only after separate opt-in", async (t) => {
  const db = await database(t);
  const handler = createPetitionHandler(() => db, liveEnv, t.mock.fn(() => new Response(null, { status: 201 })));
  const context = { deploy: preview, ip: "192.0.2.15", waitUntil: () => {} };
  assert.equal((await handler(post({ email: "yes@example.test", newsletter: "yes", phone: "079 123 45 67" }), context)).status, 200);
  assert.equal((await handler(post({ email: "no@example.test", phone: "+41 79 123 45 67" }), context)).status, 200);
  assert.equal((await handler(post({ email: "bad@example.test", newsletter: "yes", phone: "invalid" }), context)).status, 400);
  assert.equal((await handler(post({ email: "bad2@example.test", whatsapp: "yes", phone: "079 123 45 67" }), context)).status, 400);
  assert.equal((await handler(post({ email: "minor@example.test", newsletter: "yes", age_group: "under18", phone: "079 123 45 67" }), context)).status, 200);
  const signed = await db.select().from(signatures);
  const consent = await db.select().from(whatsappConsents);
  assert.equal(signed.length, 3);
  assert.equal(consent.length, 1);
  assert.equal(consent[0].signatureId, signed.find(({ email }) => email === "yes@example.test").id);
  assert.equal(consent[0].phone, "+41791234567");
  assert.equal(consent[0].wording, WHATSAPP_CONSENT_WORDING);
  assert.equal(consent[0].version, WHATSAPP_CONSENT_VERSION);
  assert.equal((await db.select().from(consents)).length, 1);
});

test("a newsletter job without stored consent never calls the newsletter API", async (t) => {
  const db = await database(t);
  const [signature] = await db.insert(signatures).values({
    firstName: "Anna", lastName: "Müller", email: "no-proof@example.org", isTest: false,
  }).returning();
  await db.insert(jobs).values({ signatureId: signature.id, kind: "petition", state: "accepted" });
  const [newsletter] = await db.insert(jobs).values({ signatureId: signature.id, kind: "newsletter", state: "queued" }).returning();
  const forbidden = t.mock.fn(() => { throw new Error("Missing proof must not call Brevo"); });
  await deliverDueJobs(db, getBrevoConfig(liveEnv), forbidden);
  assert.equal(forbidden.mock.callCount(), 0);
  const [after] = await db.select().from(jobs).where(eq(jobs.id, newsletter.id));
  assert.equal(after.state, "needs_review");
});

test("pilot denies unauthorised, unapproved and expired requests before database access", async (t) => {
  const { env, settings, testers: [first, second] } = pilotFixture();
  const forbidden = t.mock.fn(() => { throw new Error("Unapproved pilot must not access storage or Brevo"); });
  const context = { deploy: production, waitUntil: forbidden };
  const handler = createPetitionHandler(forbidden, env, forbidden);
  for (const request of [post({ email: first.email }), pilotSubmission(first, { pilot_code: second.code }), pilotSubmission(first, { email: "unlisted@example.org" })]) {
    assert.equal((await handler(request, context)).status, 503);
  }
  assert.equal((await handler(pilotSubmission(first), { ...context, deploy: { ...production, published: false } })).status, 503);
  assert.equal((await handler(post({ email: first.email, pilot_code: first.code }, { origin: "https://foreign.example.test" }), context)).status, 403);
  for (const config of [undefined, "invalid", ...[
    { marketingReviewed: false },
    { expiresAt: new Date(0).toISOString() },
    { expiresAt: new Date(Date.now() + 31 * 60_000).toISOString() },
    { testers: [first, { ...second, code: first.code }] },
  ].map((changes) => JSON.stringify({ ...settings, ...changes }))]) {
    const closed = createPetitionHandler(forbidden, { ...env, PETITION_PILOT_CONFIG: config }, forbidden);
    assert.equal((await closed(pilotSubmission(first), context)).status, 503);
  }
  const wrongList = createPetitionHandler(forbidden, { ...env, BREVO_NEWSLETTER_LIST_ID: "7" }, forbidden);
  assert.equal((await wrongList(pilotSubmission(first), context)).status, 503);
  assert.equal(forbidden.mock.callCount(), 0);
});

test("pilot stores separate test consent and only attempts delivery once to each authorised address", async (t) => {
  const db = await database(t);
  const { env, testers: [first, second] } = pilotFixture();
  const fetcher = t.mock.fn(async () => new Response(null, { status: 201 }));
  const pending = [];
  const context = { deploy: production, ip: "192.0.2.7", waitUntil: (promise) => pending.push(promise) };
  const handler = createPetitionHandler(() => db, env, fetcher);
  assert.equal((await handler(pilotSubmission(first), context)).status, 200);
  assert.equal((await handler(pilotSubmission(second, { first: "Léa", newsletter: "yes" }), context)).status, 200);
  assert.equal((await handler(pilotSubmission(first, { newsletter: "yes" }), context)).status, 200);
  await Promise.all(pending);

  const calls = fetcher.mock.calls.map(({ arguments: [url, request] }) => [new URL(url).pathname, JSON.parse(request.body)]);
  const contacts = calls.filter(([path]) => path === "/v3/contacts").map(([, body]) => body).sort((left, right) => left.email.localeCompare(right.email));
  assert.deepEqual(contacts, [
    { email: first.email, listIds: [5], updateEnabled: false, emailBlacklisted: true },
    { email: second.email, listIds: [5, 6], updateEnabled: false, emailBlacklisted: true },
  ]);
  const mails = calls.filter(([path]) => path === "/v3/smtp/email").map(([, body]) => body);
  assert.deepEqual(mails.map(({ messageVersions }) => messageVersions[0].to[0].email).sort(), [first.email, second.email]);
  assert.ok(mails.every(({ sender, headers }) => sender.email === "stefan@waldspielwinti.ch" && headers.idempotencyKey && !headers["X-Sib-Sandbox"]));
  const withoutOptIn = mails.find(({ messageVersions }) => messageVersions[0].to[0].email === first.email);
  const withOptIn = mails.find(({ messageVersions }) => messageVersions[0].to[0].email === second.email);
  assert.match(withoutOptIn.textContent, /^Hoi Anna\n\n[\s\S]*Ja, ich möchte auf dem Laufenden bleiben/);
  assert.match(withOptIn.textContent, /^Hoi Léa\n\n[\s\S]*unsere E-Mail-Updates abonniert/);
  assert.equal(calls.length, 4);

  const rows = await db.select().from(signatures);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(({ isTest }) => isTest));
  const [proof, ...others] = await db.select().from(consents);
  assert.equal(others.length, 0);
  assert.equal(proof.signatureId, rows.find(({ email }) => email === second.email).id);
  assert.equal(proof.wording, CONSENT_WORDING);
  assert.ok((await db.select().from(jobs)).every(({ state, attempts }) => state === "accepted" && attempts === 1));
  assert.deepEqual(await (await handler(new Request(endpoint), context)).json(), { count: 0, mode: "closed" });
  await deliverDueJobs(db, getBrevoConfig(env), fetcher);
  assert.equal(fetcher.mock.callCount(), 4);
});

test("an ambiguous pilot send or an existing Brevo contact is not retried", async (t) => {
  const db = await database(t);
  const { env, testers: [first, second] } = pilotFixture();
  const fetcher = t.mock.fn(async (url, request) => {
    if (url.endsWith("/smtp/email")) throw new Error("Simulated timeout");
    if (JSON.parse(request.body).email === second.email) return new Response(null, { status: 400 });
    return new Response(null, { status: 201 });
  });
  const pending = [];
  const context = { deploy: production, ip: "192.0.2.8", waitUntil: (promise) => pending.push(promise) };
  const handler = createPetitionHandler(() => db, env, fetcher);
  for (const tester of [first, second, first, second]) assert.equal((await handler(pilotSubmission(tester), context)).status, 200);
  await Promise.all(pending);
  await deliverDueJobs(db, getBrevoConfig(env), fetcher);
  assert.equal(fetcher.mock.callCount(), 3);
  assert.deepEqual((await db.select().from(jobs)).map(({ result }) => result).sort(), [
    "pilot_accepted", "pilot_brevo_http_400", "pilot_not_attempted", "pilot_outcome_unknown",
  ]);
});

test("ambiguous email failures retry with the original Brevo idempotency key", async (t) => {
  const db = await database(t);
  const fetcher = t.mock.fn(async () => new Response(null, { status: 503 }));
  const handler = createPetitionHandler(() => db, liveEnv, fetcher);
  const tasks = [];
  await handler(post({ email: "retry@example.org" }), { deploy: production, ip: "192.0.2.5", waitUntil: (task) => tasks.push(task) });
  await Promise.all(tasks);
  const [pending] = await db.select().from(jobs).where(eq(jobs.kind, "confirmation"));
  assert.equal(pending.state, "queued");
  assert.equal(pending.attempts, 1);
  await db.update(jobs).set({ nextAttemptAt: new Date() }).where(eq(jobs.id, pending.id));

  const retry = t.mock.fn(async () => Response.json({ code: "duplicate_parameter" }, { status: 400 }));
  await deliverDueJobs(db, getBrevoConfig(liveEnv), retry);
  assert.equal(JSON.parse(retry.mock.calls[0].arguments[1].body).headers.idempotencyKey, pending.id);
  const [accepted] = await db.select().from(jobs).where(eq(jobs.kind, "confirmation"));
  assert.equal(accepted.result, "already_accepted");
});

test("Brevo failures remain reviewable without losing a signature or its consent", async (t) => {
  const db = await database(t);
  const fetcher = t.mock.fn(async (url) => new Response(null, {
    status: url.endsWith("/contacts") ? 403 : 503,
  }));
  const handler = createPetitionHandler(() => db, liveEnv, fetcher);
  const tasks = [];
  const context = { deploy: production, ip: "192.0.2.6", waitUntil: (task) => tasks.push(task) };

  assert.equal((await handler(post({ email: "review@example.org", newsletter: "yes" }), context)).status, 200);
  await Promise.all(tasks);
  const [signature] = await db.select().from(signatures);
  const [consent] = await db.select().from(consents);
  assert.equal(consent.signatureId, signature.id);
  assert.equal(consent.wording, CONSENT_WORDING);

  const initial = await db.select().from(jobs);
  const confirmation = initial.find(({ kind }) => kind === "confirmation");
  const petition = initial.find(({ kind }) => kind === "petition");
  const newsletter = initial.find(({ kind }) => kind === "newsletter");
  assert.deepEqual([petition.state, petition.result, petition.attempts], ["needs_review", "brevo_http_403", 1]);
  assert.deepEqual([confirmation.state, confirmation.result, confirmation.attempts], ["queued", "brevo_http_503", 1]);
  assert.deepEqual([newsletter.state, newsletter.attempts], ["queued", 0]);

  await db.update(jobs).set({ firstAttemptAt: new Date(Date.now() - 31 * 60_000), nextAttemptAt: new Date() })
    .where(eq(jobs.id, confirmation.id));
  await deliverDueJobs(db, getBrevoConfig(liveEnv), fetcher);
  assert.equal((await handler(post({ email: "REVIEW@example.org" }), context)).status, 200);
  await Promise.all(tasks);

  const current = await db.select().from(jobs);
  const expired = current.find(({ id }) => id === confirmation.id);
  assert.deepEqual([expired.state, expired.result], ["needs_review", "retry_window_expired"]);
  assert.equal(current.length, 3);
  assert.equal(fetcher.mock.callCount(), 2);
  assert.deepEqual(await db.select().from(signatures), [signature]);
  assert.deepEqual(await db.select().from(consents), [consent]);
  assert.deepEqual(await (await handler(new Request(endpoint), context)).json(), { count: 1, mode: "live" });
});

test("Brevo preflight uses sandbox delivery and never writes a contact", async (t) => {
  const fetcher = t.mock.fn(async (url) => {
    if (url.endsWith("/senders")) return Response.json({ senders: [{ email: "stefan@waldspielwinti.ch", active: true }] });
    if (url.includes("/senders/domains/")) return Response.json({ domain: "waldspielwinti.ch", verified: true, authenticated: false });
    return new Response(null, { status: 200 });
  });
  const result = await checkBrevo(liveEnv, fetcher);
  assert.equal(result.length, 5);
  assert.ok(result.includes("Absender Stefan: aktiv: ja."));
  assert.ok(result.includes("Absenderdomain: verifiziert: ja, authentifiziert: nein."));
  const reads = fetcher.mock.calls.filter(({ arguments: [, options] }) => options.method === "GET");
  assert.deepEqual(reads.map(({ arguments: [url] }) => new URL(url).pathname).sort(), [
    "/v3/contacts/lists/5", "/v3/contacts/lists/6", "/v3/senders", "/v3/senders/domains/waldspielwinti.ch",
  ]);
  const writes = fetcher.mock.calls.filter(({ arguments: [, options] }) => options.method === "POST");
  assert.equal(writes.length, 1);
  const [url, options] = writes[0].arguments;
  assert.ok(url.endsWith("/smtp/email"));
  const message = JSON.parse(options.body);
  assert.equal(message.headers["X-Sib-Sandbox"], "drop");
  assert.deepEqual(message.to, [{ email: "preview@example.test" }]);
});

test("Netlify Server exposes the petition and newsletter APIs", () => {
  assert.deepEqual(serverConfig, { path: ["/api/petition", "/api/newsletter"] });
});

test("Brevo rejects missing, identical or unexpected list IDs", () => {
  assert.equal(getBrevoConfig({ ...liveEnv, BREVO_PETITION_LIST_ID: undefined }), null);
  assert.equal(getBrevoConfig({ ...liveEnv, BREVO_NEWSLETTER_LIST_ID: liveEnv.BREVO_PETITION_LIST_ID }), null);
  assert.equal(getBrevoConfig({ ...liveEnv, BREVO_PETITION_LIST_ID: "6", BREVO_NEWSLETTER_LIST_ID: "5" }), null);
});
