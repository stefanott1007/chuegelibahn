import { subscribeContact } from "./brevo.mjs";
import { CONSENT_VERSION, allowSubmission, claimSignup, finishSignup } from "./store.mjs";

const noStore = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const maxBodyBytes = 4096;
const keys = new Set(["first", "email", "phone", "age_group", "consent", "consent_version", "website"]);
const received = "Merci fürs Anmelden. Wenn deine Adresse für unsere Updates freigegeben ist, hörst du ab und zu von uns.";
const simulated = "Merci fürs Testen. Deine Testanmeldung ist erfasst. Es werden keine Kontakte angelegt und keine E-Mails verschickt.";
const unavailable = "Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es später noch einmal.";

function modeFor(deploy, env) {
  if (deploy?.context === "deploy-preview" || deploy?.context === "dev") return "preview";
  if (deploy?.context === "production" && deploy.published && env.NEWSLETTER_LIVE_ENABLED === "true" &&
    env.BREVO_API_KEY && env.BREVO_NEWSLETTER_LIST_ID === "6") return "live";
  return "closed";
}

function reply(request, status, message) {
  if (request.headers.get("accept")?.includes("application/json")) {
    return Response.json({ message }, { status, headers: noStore });
  }
  return new Response(`<!doctype html><html lang="de-CH"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Newsletter – Waldspiel Winti</title><link rel="stylesheet" href="/styles.css"><main class="section"><div class="shell"><h1>Newsletter</h1><p>${message}</p><a class="btn" href="/newsletter.html">Zurück zum Newsletter</a></div></main></html>`, {
    status, headers: { ...noStore, "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer" },
  });
}

async function getFields(request) {
  if (request.headers.get("content-type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded" || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBodyBytes) {
      await reader.cancel();
      return null;
    }
    body += decoder.decode(value, { stream: true });
  }
  return new URLSearchParams(body + decoder.decode());
}

function validateFields(fields, preview) {
  if (Array.from(fields.keys()).some((key) => !keys.has(key) || fields.getAll(key).length !== 1)) return null;
  if (fields.get("consent") !== "yes" || fields.get("consent_version") !== CONSENT_VERSION) return null;
  const firstName = (fields.get("first") ?? "").trim().normalize("NFC");
  const email = (fields.get("email") ?? "").trim().toLowerCase();
  const ageGroup = fields.get("age_group") || null;
  const phoneRaw = (fields.get("phone") ?? "").trim();
  const phone = phoneRaw.replace(/[\s().-]/g, "").replace(/^0(?=\d)/, "+41");
  const phoneValid = !phoneRaw || (phoneRaw.length <= 32 && /^\+[1-9]\d{7,14}$/.test(phone));
  if (!phoneValid || ![null, "under18", "18-29", "30-44", "45-59", "60plus"].includes(ageGroup)) return null;
  if (firstName.length > 80 || !/\p{L}/u.test(firstName) || /[\p{Cc}<>]/u.test(firstName)) return null;
  if (email.length > 254 || email.indexOf("@") > 64 ||
    !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(email)) return null;
  if (preview ? !email.endsWith("@example.test") : /\.(test|example|invalid|localhost)$/.test(email)) return null;
  return { firstName, email, phone: phoneRaw ? phone : null, ageGroup };
}

export function createNewsletterHandler(getDatabase, env = process.env, fetcher = fetch) {
  return async function handleNewsletter(request, context) {
    const mode = modeFor(context.deploy, env);
    if (request.method === "GET") return Response.json({ mode }, { headers: noStore });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...noStore, allow: "GET, POST" } });
    if (mode === "closed") return reply(request, 503, "Die Newsletter-Anmeldung ist noch nicht freigeschaltet.");
    if (request.headers.get("origin") !== new URL(request.url).origin) {
      return reply(request, 403, "Bitte sende das Formular direkt auf der Newsletter-Seite ab.");
    }

    const preview = mode === "preview";
    const success = () => reply(request, 200, preview ? simulated : received);
    try {
      const fields = await getFields(request);
      if (fields?.get("website")) return success();
      const input = fields && validateFields(fields, preview);
      if (!input) return reply(request, 400, preview
        ? "Bitte prüfe deine Angaben und die Einwilligung. In der Vorschau sind nur Adressen wie name@example.test erlaubt."
        : "Bitte prüfe deinen Vornamen, deine E-Mail-Adresse und die Einwilligung.");

      const db = getDatabase();
      if (!await allowSubmission(db, context.ip ?? "unknown", preview)) {
        return reply(request, 429, "Zu viele Versuche. Bitte versuche es in ein paar Minuten noch einmal.");
      }
      const { state, signup } = await claimSignup(db, input, preview);
      if (state === "pending") return reply(request, 503, "Deine Anmeldung wird noch verarbeitet. Bitte versuche es gleich noch einmal.");
      if (state !== "claimed") return success();

      let outcome;
      try {
        outcome = await subscribeContact(env.BREVO_API_KEY, { ...signup, phone: input.phone, ageGroup: input.ageGroup }, fetcher);
      } catch {
        await finishSignup(db, signup, "pending");
        return reply(request, 503, unavailable);
      }
      await finishSignup(db, signup, outcome);
      return success();
    } catch {
      console.error("Newsletter: signup could not be processed");
      return reply(request, 503, unavailable);
    }
  };
}
