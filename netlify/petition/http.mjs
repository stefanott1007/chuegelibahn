import { deliverDueJobs, getBrevoConfig, petitionMode } from "./brevo.mjs";
import { deliverPilotJobs, getPilotConfig, pilotAuthorizes } from "./pilot.mjs";
import { eq, and } from "drizzle-orm";
import { signatures } from "../../db/schema.ts";
import { surveyToken } from "./survey.mjs";
import { CONSENT_VERSION, countSignatures, expireRateBuckets, limitSubmissions, recordSignature } from "./store.mjs";

const maxBodyBytes = 4096;
const noStore = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

function reply(request, status, message) {
  if (request.headers.get("accept")?.includes("application/json")) {
    return Response.json({ message }, { status, headers: noStore });
  }
  return new Response(`<!doctype html><html lang="de-CH"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Petition – Waldspiel Winti</title><link rel="stylesheet" href="/styles.css"><main class="section"><div class="shell"><h1>Petition</h1><p>${message}</p><a class="btn" href="/petition.html#petition-form">Zurück zur Petition</a></div></main></html>`, {
    status, headers: { ...noStore, "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer" },
  });
}

async function getFields(request) {
  if (request.headers.get("content-type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded" || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    bytes += chunk.value.byteLength;
    if (bytes > maxBodyBytes) {
      await reader.cancel();
      return null;
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
  return new URLSearchParams(body + decoder.decode());
}

function validatedSignature(fields, preview, pilot = false) {
  const keys = new Set(["first", "last", "email", "newsletter", "age_group", "phone", "consent_version", "website"]);
  if (pilot) keys.add("pilot_code");
  if (Array.from(fields.keys()).some((key) => !keys.has(key) || fields.getAll(key).length !== 1)) return null;
  const firstName = (fields.get("first") ?? "").trim().normalize("NFC");
  const lastName = (fields.get("last") ?? "").trim().normalize("NFC");
  const email = (fields.get("email") ?? "").trim().toLowerCase();
  const newsletter = fields.get("newsletter");
  const ageGroup = fields.get("age_group") || null;
  const phoneRaw = (fields.get("phone") ?? "").trim();
  const phone = phoneRaw.replace(/[\s().-]/g, "").replace(/^0(?=\d)/, "+41");
  const phoneValid = !phoneRaw || (phoneRaw.length <= 32 && /^\+[1-9]\d{7,14}$/.test(phone));
  const namesValid = [firstName, lastName].every((name) => name.length <= 80 && /\p{L}/u.test(name) && !/[\p{Cc}<>]/u.test(name));
  const emailValid = email.length <= 254 && email.indexOf("@") <= 64 &&
    /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(email);
  if (!namesValid || !emailValid || !phoneValid || ![null, "yes"].includes(newsletter) || ![null, "under18", "18-29", "30-44", "45-59", "60plus"].includes(ageGroup) || fields.get("consent_version") !== CONSENT_VERSION) return null;
  if (preview ? !email.endsWith("@example.test") : /\.(test|example|invalid|localhost)$/.test(email)) return null;
  return { firstName, lastName, email, ageGroup, phone: phoneRaw ? phone : null, optIn: newsletter === "yes" };
}

export function createPetitionHandler(getDatabase, env = process.env, fetcher = fetch) {
  return async function handlePetition(request, context) {
    const mode = petitionMode(context.deploy, env);
    const preview = mode === "preview";

    try {
      if (request.method === "GET") {
        const count = await countSignatures(getDatabase(), preview);
        return Response.json({ count, mode }, { headers: {
          ...noStore,
          "Netlify-CDN-Cache-Control": "public, max-age=600, stale-while-revalidate=60",
        } });
      }
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...noStore, allow: "GET, POST" } });
      const closed = () => reply(request, 503, "Die Unterschriftensammlung ist noch nicht freigeschaltet.");
      const url = new URL(request.url);
      const pilot = mode === "closed" && url.protocol === "https:" ? getPilotConfig(context.deploy, env) : null;
      if (mode === "closed" && !pilot) return closed();
      if (request.headers.get("origin") !== url.origin) return reply(request, 403, "Bitte sende das Formular direkt auf der Petitionsseite ab.");

      let input;
      if (pilot) {
        const fields = await getFields(request);
        input = fields && !fields.get("website") && validatedSignature(fields, false, true);
        if (!input || !pilotAuthorizes(pilot, input.email, fields.get("pilot_code"))) return closed();
      }

      const db = getDatabase();
      if (!await limitSubmissions(db, context.ip ?? "unknown", preview || Boolean(pilot))) {
        return reply(request, 429, "Zu viele Versuche. Bitte versuche es in ein paar Minuten erneut.");
      }
      if (pilot) {
        if (Date.now() >= pilot.deadline) return closed();
        const savedJobs = await recordSignature(db, input, true, { pilot: true });
        if (savedJobs) {
          context.waitUntil(deliverPilotJobs(db, savedJobs, input, pilot, env, fetcher)
            .catch(() => console.error("Petition: pilot delivery could not be completed")));
        }
        return reply(request, 200, "Testunterschrift erfasst. Sie zählt nicht öffentlich. Bitte prüfe die Bestätigung im Postfach.");
      }
      if (preview) await expireRateBuckets(db);
      const fields = await getFields(request);
      if (!fields || fields.get("website")) return reply(request, 400, "Das Formular konnte nicht angenommen werden. Bitte prüfe deine Eingaben.");
      input = validatedSignature(fields, preview);
      if (!input) return reply(request, 400, preview
        ? "Prüfe deine Angaben und verwende für diese Vorschau eine Testadresse wie name@example.test."
        : "Bitte prüfe Namen und E-Mail-Adresse. Falls das Formular schon länger offen war, lade die Petitionsseite neu.");

      const inserted = await recordSignature(db, input, preview);
      if (inserted && mode === "live") {
        context.waitUntil(deliverDueJobs(db, getBrevoConfig(env), fetcher).catch(() => console.error("Petition: Brevo queue temporarily unavailable")));
      }
      const message = preview
        ? "Danke! Pro Testadresse zählt eine Unterschrift. In der Vorschau wird keine E-Mail versendet."
        : "Danke für deine Unterstützung! Pro E-Mail-Adresse zählt eine Unterschrift. Bei der ersten Eintragung senden wir dir eine Bestätigung.";
      // Only an actually new signature receives a survey access token.
      // The token cannot be used to read or change petition details.
      if (inserted && env.BREVO_API_KEY && request.headers.get("accept")?.includes("application/json")) {
        const [signed] = await db.select({ id: signatures.id }).from(signatures)
          .where(and(eq(signatures.email, input.email), eq(signatures.isTest, preview)));
        const token = signed && surveyToken(signed.id, env.BREVO_API_KEY);
        if (token) return Response.json({ message, surveyToken: token }, { status: 200, headers: noStore });
      }
      return reply(request, 200, message);
    } catch {
      console.error("Petition: request could not be processed");
      return reply(request, 503, "Die Petition ist vorübergehend nicht erreichbar. Bitte versuche es später erneut.");
    }
  };
}
