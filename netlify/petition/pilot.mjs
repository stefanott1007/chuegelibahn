import { timingSafeEqual } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { jobs } from "../../db/schema.ts";
import { brevoRequest, confirmationMessage, getBrevoConfig } from "./brevo.mjs";

const codeFormat = /^[a-f0-9]{64}$/;
const maxWindow = 30 * 60_000;

export function getPilotConfig(deploy, env, now = Date.now()) {
  if (deploy?.context !== "production" || deploy.published !== true || env.PETITION_LIVE_ENABLED === "true") return null;
  const brevo = getBrevoConfig(env);
  if (brevo?.petitionListId !== 5 || brevo.newsletterListId !== 6 || !env.PETITION_PILOT_CONFIG) return null;

  try {
    const { expiresAt, marketingReviewed, testers } = JSON.parse(env.PETITION_PILOT_CONFIG);
    const deadline = Date.parse(expiresAt);
    if (marketingReviewed !== true || typeof expiresAt !== "string" || !expiresAt.endsWith("Z") ||
        !(deadline > now && deadline - now <= maxWindow) || !Array.isArray(testers) || testers.length !== 2) return null;
    if (!testers.every((tester) => typeof tester?.email === "string" && typeof tester.code === "string" && codeFormat.test(tester.code))) return null;
    const accounts = testers.map(({ email, code }) => ({ email: email.trim().toLowerCase(), code }));
    if (accounts.some(({ email }) => !email || /\.(test|invalid|example|localhost)$/.test(email)) ||
        accounts[0].email === accounts[1].email || accounts[0].code === accounts[1].code) return null;
    return { accounts, brevo, deadline };
  } catch {
    return null;
  }
}

export function pilotAuthorizes(config, email, code) {
  if (typeof code !== "string" || !codeFormat.test(code)) return false;
  const supplied = Buffer.from(code, "hex");
  return config.accounts.some((account) => timingSafeEqual(Buffer.from(account.code, "hex"), supplied) && account.email === email);
}

async function pilotAttempt(db, ids, canSend, send) {
  if (!canSend()) return false;
  const started = await db.update(jobs).set({ attempts: 1, firstAttemptAt: new Date(), result: "pilot_outcome_unknown" })
    .where(and(inArray(jobs.id, ids), eq(jobs.state, "needs_review"), eq(jobs.result, "pilot_not_attempted"), eq(jobs.attempts, 0)))
    .returning({ id: jobs.id });
  if (started.length !== ids.length || !canSend()) return false;

  let accepted = false;
  let result = "pilot_outcome_unknown";
  try {
    const response = await send();
    accepted = response.ok;
    result = accepted ? "pilot_accepted" : `pilot_brevo_http_${response.status}`;
  } catch {
    return false;
  }
  await db.update(jobs).set({ state: accepted ? "accepted" : "needs_review", result })
    .where(inArray(jobs.id, ids));
  return accepted;
}

export async function deliverPilotJobs(db, savedJobs, { email, firstName }, config, env, fetcher) {
  const confirmation = savedJobs.find(({ kind }) => kind === "confirmation");
  const memberships = savedJobs.filter(({ kind }) => kind === "petition" || kind === "newsletter");
  if (!confirmation || !memberships.some(({ kind }) => kind === "petition")) return;
  const canSend = () => Date.now() < config.deadline && env.PETITION_LIVE_ENABLED !== "true";
  const { apiKey, petitionListId, newsletterListId } = config.brevo;
  const optIn = memberships.some(({ kind }) => kind === "newsletter");
  const listIds = optIn ? [petitionListId, newsletterListId] : [petitionListId];
  const created = await pilotAttempt(db, memberships.map(({ id }) => id), canSend, () =>
    brevoRequest(apiKey, "/contacts", { email, listIds, updateEnabled: false, emailBlacklisted: true }, fetcher));
  if (!created) return;
  await pilotAttempt(db, [confirmation.id], canSend, () =>
    brevoRequest(apiKey, "/smtp/email", confirmationMessage(email, confirmation.id, { firstName, optIn }), fetcher));
}
