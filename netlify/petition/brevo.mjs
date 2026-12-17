import { claimJobs, deliveryRecipient, finishJob } from "./store.mjs";
import { unsubscribeLink } from "../newsletter/unsubscribe.mjs";

export const SENDER = { name: "Stefan – Waldspiel Winti", email: "stefan@waldspielwinti.ch" };
const newsletterUrl = "https://waldspielwinti.ch/newsletter.html";
const unsubscribeEmail = "stefan@waldspielwinti.ch";

function readListId(value) {
  const id = Number(value);
  return /^[1-9]\d*$/.test(value ?? "") && Number.isSafeInteger(id) ? id : null;
}

export function getBrevoConfig(env) {
  const petitionListId = readListId(env.BREVO_PETITION_LIST_ID);
  const newsletterListId = readListId(env.BREVO_NEWSLETTER_LIST_ID);
  if (!env.BREVO_API_KEY || petitionListId !== 5 || newsletterListId !== 6) return null;
  return { apiKey: env.BREVO_API_KEY, petitionListId, newsletterListId };
}

export function petitionMode(deploy, env = process.env) {
  if (deploy?.context === "deploy-preview" || deploy?.context === "dev") return "preview";
  if (deploy?.context === "production" && deploy.published && env.PETITION_LIVE_ENABLED === "true" && getBrevoConfig(env)) return "live";
  return "closed";
}

export function brevoRequest(apiKey, path, body, fetcher = fetch) {
  return fetcher(`https://api.brevo.com/v3${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "api-key": apiKey, accept: "application/json", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
}

function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function confirmationMessage(email, id, { firstName, optIn = false, sandbox = false, unsubscribeUrl = null }) {
  const headers = { idempotencyKey: id };
  if (sandbox) headers["X-Sib-Sandbox"] = "drop";
  const displayName = firstName ? firstName[0].toLocaleUpperCase("de-CH") + firstName.slice(1) : firstName;
  const greeting = `Hoi ${displayName}`;
  const unsubscribeSubject = "Abmeldung Waldspiel Winti Updates";
  const optOutUrl = unsubscribeUrl ?? `mailto:${unsubscribeEmail}?subject=${encodeURIComponent(unsubscribeSubject)}`;
  const unsubscribeText = unsubscribeUrl
    ? `Keine Updates mehr? Hier abmelden: ${unsubscribeUrl}`
    : `Keine Updates mehr? Schreib uns an ${unsubscribeEmail} mit dem Betreff «${unsubscribeSubject}».`;
  const thanks = "Merci vielmal für deine Unterschrift. Schön, dass du dich für mehr naturnahe Spielmöglichkeiten in Winterthur einsetzt.";
  const next = "Wie geht's jetzt weiter?";
  const goal = "Wir sammeln weiter Unterschriften. Unser Ziel sind 20’000 Stimmen. Damit möchten wir dem Stadtrat zeigen, dass sich viele Menschen mehr Platz zum Spielen und Entdecken draussen wünschen.";
  const handover = "Anschliessend möchten wir die Petition persönlich überreichen.";
  const updates = optIn
    ? "Schön, dass du auch unsere E-Mail-Updates abonniert hast. Wir halten dich auf dem Laufenden, wie es mit der Petition weitergeht."
    : "Das ist vorerst die letzte E-Mail, die du von uns erhältst. Möchtest du trotzdem erfahren, wie es mit der Petition weitergeht? Dann melde dich hier für unsere Neuigkeiten an.";
  const cta = "Ja, ich möchte auf dem Laufenden bleiben";
  return {
    sender: SENDER,
    subject: "Merci für deine Unterschrift",
    textContent: [greeting, thanks, next, goal, handover, updates, ...(optIn ? [unsubscribeText] : [`${cta}: ${newsletterUrl}`]), "Liebe Grüsse\nStefan"].join("\n\n"),
    htmlContent: `<p>${escapeHtml(greeting)}</p><p>${thanks}</p><p><strong>${next}</strong></p><p>${goal}</p><p>${handover}</p><p>${optIn ? updates : updates.replace("Das ist vorerst die letzte E-Mail, die du von uns erhältst.", "<strong>Das ist vorerst die letzte E-Mail, die du von uns erhältst.</strong>")}</p>${optIn ? `<p>Keine Updates mehr? <a href="${optOutUrl}">Hier abmelden</a>.</p>` : `<p><a href="${newsletterUrl}">${cta}</a></p>`}<p>Liebe Grüsse<br>Stefan</p>`,
    headers,
    ...(sandbox ? { to: [{ email }] } : { messageVersions: [{ to: [{ email }] }] }),
  };
}

const ageGroupLabels = {
  under18: "Unter 18",
  "18-29": "18–29",
  "30-44": "30–44",
  "45-59": "45–59",
  "60plus": "60 oder älter",
};

export function petitionContactAttributes({ firstName, lastName, phone, ageGroup }) {
  const attributes = { VORNAME: firstName, NACHNAME: lastName };
  // Do not erase existing contact details with empty, optional petition fields.
  if (phone) attributes.TELEFONNUMMER = phone;
  if (ageGroup && ageGroupLabels[ageGroup]) attributes.ALTERSGRUPPE = ageGroupLabels[ageGroup];
  return attributes;
}

// First delivery is attempted immediately after signing; the hourly job handles failures.
const retryWindow = 3 * 60 * 60_000;

async function deliver(db, job, config, fetcher) {
  if (Date.now() - job.firstAttemptAt.getTime() >= retryWindow) {
    return finishJob(db, job, { state: "needs_review", result: "retry_window_expired" });
  }
  const recipient = await deliveryRecipient(db, job);
  if (!recipient) return finishJob(db, job, { state: "needs_review", result: "missing_recipient_or_consent" });
  const { email, firstName, optIn } = recipient;

  let result;
  try {
    const confirmation = job.kind === "confirmation";
    const listId = job.kind === "newsletter" ? config.newsletterListId : config.petitionListId;
    const response = await brevoRequest(config.apiKey, confirmation ? "/smtp/email" : "/contacts",
      confirmation ? confirmationMessage(email, job.id, { firstName, optIn, unsubscribeUrl: optIn ? unsubscribeLink(email, config.apiKey) : null }) : {
        email, listIds: [listId], updateEnabled: true,
        ...(job.kind === "petition" ? { attributes: petitionContactAttributes(recipient) } : {}),
      }, fetcher);
    if (response.ok) {
      result = { state: "accepted", result: null };
    } else {
      const problem = confirmation && response.status === 400 ? await response.json().catch(() => null) : null;
      if (problem?.code === "duplicate_parameter") {
        result = { state: "accepted", result: "already_accepted" };
      } else if (response.status !== 429 && response.status < 500) {
        result = { state: "needs_review", result: `brevo_http_${response.status}` };
      } else {
        result = { state: "queued", result: `brevo_http_${response.status}` };
      }
    }
  } catch {
    result = { state: "queued", result: "brevo_unavailable" };
  }
  await finishJob(db, job, result);
}

export async function deliverDueJobs(db, config, fetcher = fetch) {
  const due = await claimJobs(db);
  while (due.length) {
    const results = await Promise.allSettled(due.splice(0, 4).map((job) => deliver(db, job, config, fetcher)));
    if (results.some((result) => result.status === "rejected")) console.error("Petition: Brevo job state could not be saved");
  }
}
