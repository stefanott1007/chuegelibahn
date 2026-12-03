import { claimJobs, deliveryRecipient, finishJob } from "./store.mjs";

export const SENDER = { name: "Stefan – Waldspiel Winti", email: "stefan@waldspielwinti.ch" };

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

export function confirmationMessage(email, id, { optIn = false, sandbox = false } = {}) {
  const headers = { idempotencyKey: id };
  if (sandbox) headers["X-Sib-Sandbox"] = "drop";
  const thanks = "Danke, dass du die Petition für mehr naturnahe Spielmöglichkeiten in Winterthur unterschrieben hast. Deine Unterschrift ist bei uns eingegangen.";
  const updates = optIn
    ? "Du hast dich für Neuigkeiten angemeldet. Wir informieren dich per E-Mail über den weiteren Projektverlauf."
    : "Ohne zusätzliche Anmeldung erhältst du von uns keine weiteren Projekt-Updates zu dieser Petition.";
  return {
    sender: SENDER,
    subject: "Danke für deine Unterschrift – Waldspiel Winti",
    textContent: `Hoi\n\n${thanks}\n\n${updates}\n\nLiebe Grüsse\nStefan von Waldspiel Winti`,
    htmlContent: `<p>Hoi</p><p>${thanks}</p><p>${updates}</p><p>Liebe Grüsse<br>Stefan von Waldspiel Winti</p>`,
    headers,
    ...(sandbox ? { to: [{ email }] } : { messageVersions: [{ to: [{ email }] }] }),
  };
}

const retryWindow = 20 * 60_000;

async function deliver(db, job, config, fetcher) {
  if (Date.now() - job.firstAttemptAt.getTime() >= retryWindow) {
    return finishJob(db, job, { state: "needs_review", result: "retry_window_expired" });
  }
  const recipient = await deliveryRecipient(db, job);
  if (!recipient) return finishJob(db, job, { state: "needs_review", result: "missing_recipient_or_consent" });
  const { email, optIn } = recipient;

  let result;
  try {
    const confirmation = job.kind === "confirmation";
    const listId = job.kind === "newsletter" ? config.newsletterListId : config.petitionListId;
    const response = await brevoRequest(config.apiKey, confirmation ? "/smtp/email" : "/contacts",
      confirmation ? confirmationMessage(email, job.id, { optIn }) : { email, listIds: [listId], updateEnabled: true }, fetcher);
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
