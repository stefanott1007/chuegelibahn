import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { jobs, newsletterSignups, signatures } from "../../db/schema.ts";
import { brevoRequest } from "../petition/brevo.mjs";

const site = "https://waldspielwinti.ch";
const listId = 6;
const noStore = { "cache-control": "no-store", "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

function signature(value, apiKey) {
  return createHmac("sha256", apiKey).update("waldspiel-newsletter-unsubscribe-v1:" + value).digest();
}

export function unsubscribeToken(email, apiKey) {
  const payload = Buffer.from(email.toLowerCase(), "utf8").toString("base64url");
  return payload + "." + signature(payload, apiKey).toString("base64url");
}

export function unsubscribeLink(email, apiKey) {
  return site + "/api/unsubscribe?token=" + encodeURIComponent(unsubscribeToken(email, apiKey));
}

export function verifyUnsubscribeToken(token, apiKey) {
  if (typeof token !== "string" || token.length > 512 || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(token)) return null;
  const [payload, mac] = token.split(".");
  const expected = signature(payload, apiKey);
  const actual = Buffer.from(mac, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const email = Buffer.from(payload, "base64url").toString("utf8");
  if (!email || email.length > 254 || email !== email.toLowerCase() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function page(message, buttonToken = null, status = 200) {
  const form = buttonToken ? `<form method="post" action="/api/unsubscribe"><input type="hidden" name="token" value="${buttonToken}"><button class="btn" type="submit">Vom Newsletter abmelden</button></form>` : "";
  return new Response(`<!doctype html><html lang="de-CH"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Newsletter abmelden – Waldspiel Winti</title><link rel="stylesheet" href="/styles.css"></head><body><main class="section"><div class="shell"><h1>Newsletter abmelden</h1><p>${message}</p>${form}<p><a href="/index.html">Zurück zur Website</a></p></div></main></body></html>`, { status, headers: noStore });
}

async function removeFromNewsletter(email, apiKey, fetcher) {
  const lookup = await brevoRequest(apiKey, `/contacts/${encodeURIComponent(email)}?identifierType=email_id`, undefined, fetcher);
  if (lookup.status === 404) return;
  if (!lookup.ok) throw new Error("Brevo contact lookup failed");
  const contact = await lookup.json();
  if (!Array.isArray(contact?.listIds)) throw new Error("Brevo contact lists unavailable");
  if (!contact.listIds.includes(listId)) return;
  const response = await brevoRequest(apiKey, `/contacts/lists/${listId}/contacts/remove`, { emails: [email] }, fetcher);
  if (!response.ok) throw new Error("Brevo list removal failed");
  if (response.status !== 204) {
    const body = await response.json().catch(() => null);
    if (!body?.contacts?.success?.some((value) => value.toLowerCase() === email)) {
      throw new Error("Brevo did not confirm newsletter removal");
    }
  }
}

async function suppressOutstandingNewsletterJobs(db, email) {
  const ids = db.select({ id: signatures.id }).from(signatures).where(eq(signatures.email, email));
  await db.transaction(async (tx) => {
    await tx.update(jobs).set({ state: "needs_review", result: "newsletter_unsubscribed" }).where(and(
      eq(jobs.kind, "newsletter"), eq(jobs.state, "queued"), inArray(jobs.signatureId, ids),
    ));
    await tx.update(newsletterSignups).set({ state: "suppressed", retryAfter: null }).where(and(
      eq(newsletterSignups.email, email), eq(newsletterSignups.isTest, false),
    ));
  });
}

export function createUnsubscribeHandler(getDatabase, env = process.env, fetcher = fetch) {
  return async (request, context) => {
    if (context.deploy?.context !== "production" || !context.deploy?.published ||
      !env.BREVO_API_KEY || env.BREVO_NEWSLETTER_LIST_ID !== "6") {
      return page("Die Abmeldung ist momentan nicht erreichbar.", null, 503);
    }
    const url = new URL(request.url);
    if (request.method === "GET") {
      const token = url.searchParams.get("token");
      return verifyUnsubscribeToken(token, env.BREVO_API_KEY)
        ? page("Du möchtest keine E-Mail-Updates mehr erhalten? Bestätige deine Abmeldung hier. Deine Petitionsunterschrift bleibt erhalten.", token)
        : page("Dieser Abmeldelink ist ungültig. Bitte kontaktiere uns unter stefan@waldspielwinti.ch.", null, 400);
    }
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...noStore, allow: "GET, POST" } });
    if (request.headers.get("origin") !== url.origin || request.headers.get("content-type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded") {
      return page("Die Anfrage konnte nicht verarbeitet werden.", null, 403);
    }
    const body = await request.text();
    if (body.length > 1024) return page("Die Anfrage ist ungültig.", null, 400);
    const fields = new URLSearchParams(body);
    if ([...fields.keys()].some((key) => key !== "token") || fields.getAll("token").length !== 1) return page("Die Anfrage ist ungültig.", null, 400);
    const email = verifyUnsubscribeToken(fields.get("token"), env.BREVO_API_KEY);
    if (!email) return page("Dieser Abmeldelink ist ungültig.", null, 400);
    try {
      // Cancel pending list additions before removing membership from Brevo.
      await suppressOutstandingNewsletterJobs(getDatabase(), email);
      await removeFromNewsletter(email, env.BREVO_API_KEY, fetcher);
      return page("Du bist vom Newsletter abgemeldet. Deine Petitionsunterschrift bleibt bestehen.");
    } catch {
      console.error("Newsletter: unsubscribe could not be completed");
      return page("Die Abmeldung hat leider nicht geklappt. Bitte versuche es nochmals oder schreib an stefan@waldspielwinti.ch.", null, 503);
    }
  };
}
