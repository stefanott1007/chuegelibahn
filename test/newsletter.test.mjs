import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { newsletterSignups, signatures } from "../db/schema.ts";
import { createNewsletterHandler } from "../netlify/newsletter/http.mjs";
import { CONSENT_VERSION, CONSENT_WORDING } from "../netlify/newsletter/store.mjs";
import { confirmationMessage } from "../netlify/petition/brevo.mjs";
import { createUnsubscribeHandler, unsubscribeLink, unsubscribeToken, verifyUnsubscribeToken } from "../netlify/newsletter/unsubscribe.mjs";

const origin = "https://waldspielwinti.example.test";
const endpoint = `${origin}/api/newsletter`;
const preview = { deploy: { context: "deploy-preview" }, ip: "192.0.2.1" };
const production = { ...preview, deploy: { context: "production", published: true } };
const fixtureEnv = { NEWSLETTER_LIVE_ENABLED: "true", BREVO_API_KEY: "test-only-placeholder", BREVO_NEWSLETTER_LIST_ID: "6" };
const fields = { first: "Léa", email: "lea@example.test", phone: "+41 79 123 45 67", age_group: "30-44", consent: "yes", consent_version: CONSENT_VERSION, website: "" };

function submit(overrides = {}, headers = {}) {
  return new Request(endpoint, {
    method: "POST",
    headers: { origin, accept: "application/json", ...headers },
    body: new URLSearchParams({ ...fields, ...overrides }),
  });
}

async function database(t) {
  const postgres = new PGlite();
  t.after(() => postgres.close());
  const migrations = new URL("../netlify/database/migrations/", import.meta.url);
  for (const folder of (await readdir(migrations)).sort()) {
    await postgres.exec(await readFile(new URL(`${folder}/migration.sql`, migrations), "utf8"));
  }
  return drizzle({ client: postgres });
}

test("the newsletter consent is unchecked and matches the version and wording saved by the server", async () => {
  const html = await readFile(new URL("../newsletter.html", import.meta.url), "utf8");
  assert.match(html, /action="\/api\/newsletter"/);
  assert.ok(html.includes(`name="consent_version" value="${CONSENT_VERSION}"`));
  assert.ok(html.includes(`for="newsletter-consent">${CONSENT_WORDING}</label>`));
  const checkbox = html.match(/<input id="newsletter-consent"[^>]+>/)?.[0];
  assert.match(checkbox, /type="checkbox" required/);
  assert.doesNotMatch(checkbox, /\bchecked\b/);
  assert.match(html, /name="phone" type="tel"/);
  assert.match(html, /name="age_group"/);
  assert.match(html, /Wie viele Sommer hast du schon erlebt\?/);
  const message = confirmationMessage("lea@example.test", "fixture", { firstName: "Léa" });
  assert.match(message.htmlContent, /href="https:\/\/waldspielwinti\.ch\/newsletter\.html"/);
});

test("preview stores one simulated consent under concurrent duplicate submissions and never calls Brevo", async (t) => {
  const db = await database(t);
  const fetcher = t.mock.fn(async () => { throw new Error("Unexpected network request"); });
  const handler = createNewsletterHandler(() => db, fixtureEnv, fetcher);
  const response = await handler(new Request(endpoint), preview);
  assert.deepEqual(await response.json(), { mode: "preview" });
  const outcomes = await Promise.all([
    handler(submit(), preview),
    handler(submit({ email: "LEA@EXAMPLE.TEST" }, { accept: "text/html" }), preview),
  ]);
  assert.deepEqual(outcomes.map(({ status }) => status), [200, 200]);
  assert.match((await outcomes[0].json()).message, /Testanmeldung ist erfasst/);
  assert.match(await outcomes[1].text(), /Testanmeldung ist erfasst/);
  const [row, duplicate] = await db.select().from(newsletterSignups);
  assert.equal(duplicate, undefined);
  assert.ok(row.grantedAt instanceof Date);
  assert.deepEqual([row.email, row.firstName, row.version, row.wording, row.state, row.isTest],
    [fields.email, fields.first, CONSENT_VERSION, CONSENT_WORDING, "simulated", true]);
  assert.deepEqual(await db.select().from(signatures), []);
  assert.equal(fetcher.mock.callCount(), 0);
});

test("signup rejects missing consent, bad data and other origins; the honeypot stores nothing", async () => {
  const handler = createNewsletterHandler(() => assert.fail("Unexpected database access"), fixtureEnv);
  for (const overrides of [{ consent: "" }, { consent_version: "stale" }, { first: "123" }, { email: "lea@example.org" }, { first: "a".repeat(5000) }, { age_group: "nope" }, { phone: "nonsense" }]) {
    assert.equal((await handler(submit(overrides), preview)).status, 400);
  }
  assert.equal((await handler(submit({}, { origin: "https://example.org" }), preview)).status, 403);
  assert.equal((await handler(submit({ website: "https://spam.example" }), preview)).status, 200);
});

test("rate limiting applies across distinct addresses", async (t) => {
  const db = await database(t);
  const handler = createNewsletterHandler(() => db);
  for (let index = 0; index < 8; index++) {
    assert.equal((await handler(submit({ email: `person${index}@example.test` }), preview)).status, 200);
  }
  assert.equal((await handler(submit({ email: "extra@example.test" }), preview)).status, 429);
  assert.equal((await db.select().from(newsletterSignups)).length, 8);
});

test("live requests are closed without independent approval and never run on unpublished deploys", async () => {
  const fail = () => assert.fail("Unexpected dependency access");
  const noApproval = createNewsletterHandler(fail, { ...fixtureEnv, NEWSLETTER_LIVE_ENABLED: undefined }, fail);
  const enabled = createNewsletterHandler(fail, fixtureEnv, fail);
  assert.deepEqual(await (await noApproval(new Request(endpoint), production)).json(), { mode: "closed" });
  assert.equal((await noApproval(submit({ email: "lea@example.org" }), production)).status, 503);
  assert.equal((await enabled(submit(), { deploy: { context: "production", published: false } })).status, 503);
  assert.equal((await enabled(submit(), production)).status, 400);
});

test("live signup creates a new contact once, adds an existing contact to list 6 only, and respects opt-outs", async (t) => {
  const db = await database(t);
  const contact = { emailBlacklisted: false, listIds: [5] };
  const fetcher = t.mock.fn(async (url, options) => {
    const { pathname } = new URL(url);
    if (options.method === "PUT") return new Response(null, { status: 204 });
    if (options.method === "POST") return pathname === "/v3/contacts"
      ? new Response(null, { status: 201 })
      : Response.json({ contacts: { success: ["existing@example.org"], failure: [] } }, { status: 201 });
    const email = decodeURIComponent(pathname.split("/").at(-1));
    if (email === "new@example.org") return new Response(null, { status: 404 });
    if (email === "blocked@example.org") return Response.json({ ...contact, emailBlacklisted: true });
    if (email === "unsubscribed@example.org") return Response.json({ ...contact, listUnsubscribed: [6] });
    if (email === "member@example.org") return Response.json({ ...contact, listIds: [5, 6] });
    return Response.json(contact);
  });
  const handler = createNewsletterHandler(() => db, fixtureEnv, fetcher);
  const send = (email) => handler(submit({ email }), production);
  const firstResponse = await send("new@example.org");
  assert.equal(firstResponse.status, 200);
  const firstMessage = await firstResponse.json();
  for (const email of ["NEW@example.org", "existing@example.org", "blocked@example.org", "unsubscribed@example.org", "member@example.org"]) {
    const response = await send(email);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), firstMessage);
  }
  const calls = fetcher.mock.calls.map(({ arguments: [url, options] }) => ({ path: new URL(url).pathname, ...options }));
  assert.equal(calls.filter(({ method }) => method === "GET").length, 5);
  const writes = calls.filter(({ method }) => method === "POST").map(({ path, body }) => [path, JSON.parse(body)]);
  assert.deepEqual(writes, [
    ["/v3/contacts", { email: "new@example.org", attributes: { VORNAME: "Léa", TELEFONNUMMER: "+41791234567", ALTERSGRUPPE: "30–44" }, listIds: [6], updateEnabled: false }],
    ["/v3/contacts/lists/6/contacts/add", { emails: ["existing@example.org"] }],
  ]);
  const attributeUpdates = calls.filter(({ method }) => method === "PUT").map(({ body }) => JSON.parse(body));
  assert.equal(attributeUpdates.length, 2);
  assert.deepEqual(attributeUpdates[0], { attributes: { VORNAME: "Léa", TELEFONNUMMER: "+41791234567", ALTERSGRUPPE: "30–44" } });
  const rows = await db.select().from(newsletterSignups);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.filter(({ state }) => state === "suppressed").map(({ email }) => email).sort(),
    ["blocked@example.org", "unsubscribed@example.org"]);
});

test("a failed list update is not shown as success and a retry rechecks opt-out without altering the consent", async (t) => {
  const db = await database(t);
  let blocked = false;
  const fetcher = t.mock.fn(async (_url, options) => options.method === "GET"
    ? Response.json({ emailBlacklisted: blocked, listIds: [5] })
    : options.method === "PUT" ? new Response(null, { status: 204 })
      : Response.json({ contacts: { success: [], failure: ["lea@example.org"] } }, { status: 201 }));
  const handler = createNewsletterHandler(() => db, fixtureEnv, fetcher);
  const initial = await handler(submit({ email: "lea@example.org" }), production);
  assert.equal(initial.status, 503);
  const [before] = await db.select().from(newsletterSignups);
  assert.equal(before.state, "pending");
  blocked = true;
  assert.equal((await handler(submit({ email: "lea@example.org", first: "Luc" }), production)).status, 200);
  const [after] = await db.select().from(newsletterSignups);
  assert.deepEqual(after, { ...before, state: "suppressed", retryAfter: null });
  assert.equal(fetcher.mock.callCount(), 4);
});

test("simultaneous live submissions cannot create two calls to add the same email", async (t) => {
  const db = await database(t);
  const lookupStarted = Promise.withResolvers();
  const releaseLookup = Promise.withResolvers();
  const fetcher = t.mock.fn(async (_url, options) => {
    if (options.method === "GET") {
      lookupStarted.resolve();
      await releaseLookup.promise;
      return new Response(null, { status: 404 });
    }
    return new Response(null, { status: 201 });
  });
  const handler = createNewsletterHandler(() => db, fixtureEnv, fetcher);
  const first = handler(submit({ email: "lea@example.org" }), production);
  await lookupStarted.promise;
  try {
    assert.equal((await handler(submit({ email: "LEA@example.org" }), production)).status, 503);
  } finally {
    releaseLookup.resolve();
  }
  assert.equal((await first).status, 200);
  assert.equal((await handler(submit({ email: "lea@example.org" }), production)).status, 200);
  assert.equal(fetcher.mock.callCount(), 2);
});

test("newsletter opt-out uses signed confirmation and removes only list 6", async (t) => {
  const email = "lea@example.org";
  const token = unsubscribeToken(email, fixtureEnv.BREVO_API_KEY);
  assert.equal(verifyUnsubscribeToken(token, fixtureEnv.BREVO_API_KEY), email);
  assert.equal(verifyUnsubscribeToken(token + "a", fixtureEnv.BREVO_API_KEY), null);
  assert.match(unsubscribeLink(email, fixtureEnv.BREVO_API_KEY), /\/api\/unsubscribe\?token=/);
  const message = confirmationMessage(email, "sample", {
    firstName: "Léa", optIn: true, unsubscribeUrl: unsubscribeLink(email, fixtureEnv.BREVO_API_KEY),
  });
  assert.match(message.htmlContent, /Hier abmelden/);
  assert.match(message.textContent, /\/api\/unsubscribe\?token=/);

  const db = await database(t);
  const fetcher = t.mock.fn(async (url, options) => {
    const path = new URL(url).pathname;
    if (options.method === "GET") return Response.json({ listIds: [5, 6] });
    assert.equal(path, "/v3/contacts/lists/6/contacts/remove");
    assert.deepEqual(JSON.parse(options.body), { emails: [email] });
    return Response.json({ contacts: { success: [email], failure: [] } }, { status: 201 });
  });
  const handler = createUnsubscribeHandler(() => db, fixtureEnv, fetcher);
  const url = `${origin}/api/unsubscribe?token=${token}`;
  const get = await handler(new Request(url), production);
  assert.equal(get.status, 200);
  assert.match(await get.text(), /Vom Newsletter abmelden/);
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal((await handler(new Request(url, { method: "POST", headers: {
    origin, "content-type": "application/x-www-form-urlencoded",
  }, body: new URLSearchParams({ token }) }), production)).status, 200);
  assert.equal(fetcher.mock.callCount(), 2);
  assert.deepEqual(await db.select().from(signatures), []);
});

test("invalid unsubscribe links cannot change Brevo or database", async (t) => {
  const db = await database(t);
  const forbidden = t.mock.fn(() => { throw new Error("Unexpected Brevo call"); });
  const handler = createUnsubscribeHandler(() => db, fixtureEnv, forbidden);
  assert.equal((await handler(new Request(`${origin}/api/unsubscribe?token=bad`), production)).status, 400);
  assert.equal((await handler(new Request(`${origin}/api/unsubscribe`, { method: "POST", headers: {
    origin, "content-type": "application/x-www-form-urlencoded",
  }, body: new URLSearchParams({ token: "bad" }) }), production)).status, 400);
  assert.equal(forbidden.mock.callCount(), 0);
});
