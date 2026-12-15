import { createHash } from "node:crypto";
import { and, count, eq, exists, inArray, lt, lte, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { consents, jobs, rateBuckets, signatures, whatsappConsents } from "../../db/schema.ts";

export const CONSENT_VERSION = "2026-12-15.3";
export const CONSENT_WORDING = "Ja, ich möchte E-Mail-Updates zur Petition und ab und zu Tipps fürs Spielen draussen erhalten. Wenn ich meine Handynummer angebe, darf mich Waldspiel Winti einmalig per WhatsApp kontaktieren, um Danke zu sagen und mir den Petitionslink zum Teilen zu schicken.";

export const WHATSAPP_CONSENT_VERSION = "2026-12-15.2";
export const WHATSAPP_CONSENT_WORDING = CONSENT_WORDING;

export async function countSignatures(db, isTest) {
  const [row] = await db.select({ count: count() }).from(signatures).where(eq(signatures.isTest, isTest));
  return row.count;
}

export async function recordSignature(db, input, isTest, { pilot = false } = {}) {
  if (pilot && !isTest) throw new Error("A pilot signature must be a test record");
  return db.transaction(async (transaction) => {
    const [signed] = await transaction.insert(signatures).values({
      firstName: input.firstName, lastName: input.lastName, email: input.email, ageGroup: input.ageGroup ?? null, isTest,
    }).onConflictDoNothing({ target: [signatures.isTest, signatures.email] }).returning();
    if (!signed) return false;

    if (input.whatsappPhone) {
      await transaction.insert(whatsappConsents).values({
        signatureId: signed.id,
        phone: input.whatsappPhone,
        grantedAt: signed.signedAt,
        version: WHATSAPP_CONSENT_VERSION,
        wording: WHATSAPP_CONSENT_WORDING,
      });
    }

    const state = pilot ? "needs_review" : isTest ? "simulated" : "queued";
    const newJobs = [
      { signatureId: signed.id, kind: "confirmation", state },
      { signatureId: signed.id, kind: "petition", state },
    ];
    if (input.optIn) {
      await transaction.insert(consents).values({
        signatureId: signed.id, grantedAt: signed.signedAt, version: CONSENT_VERSION, wording: CONSENT_WORDING,
      });
      newJobs.push({ signatureId: signed.id, kind: "newsletter", state });
    }
    if (pilot) {
      return transaction.insert(jobs).values(newJobs.map((job) => ({ ...job, result: "pilot_not_attempted" })))
        .returning({ id: jobs.id, kind: jobs.kind });
    }
    await transaction.insert(jobs).values(newJobs);
    return true;
  });
}

const minute = 60_000;

export async function limitSubmissions(db, ip, isTest, now = Date.now()) {
  const networkWindow = new Date(Math.floor(now / (10 * minute)) * 10 * minute);
  const globalWindow = new Date(Math.floor(now / minute) * minute);
  const network = createHash("sha256").update(`${isTest}:${networkWindow.toISOString()}:${ip}`).digest("hex");
  const global = isTest ? "preview-total" : "live-total";
  const [local] = await db.insert(rateBuckets).values({ bucket: networkWindow, fingerprint: network })
    .onConflictDoUpdate({ target: [rateBuckets.bucket, rateBuckets.fingerprint], set: { attempts: sql`${rateBuckets.attempts} + 1` } })
    .returning({ attempts: rateBuckets.attempts });
  if (local.attempts > 8) return false;

  const [total] = await db.insert(rateBuckets).values({ bucket: globalWindow, fingerprint: global })
    .onConflictDoUpdate({ target: [rateBuckets.bucket, rateBuckets.fingerprint], set: { attempts: sql`${rateBuckets.attempts} + 1` } })
    .returning({ attempts: rateBuckets.attempts });
  return total.attempts <= 100;
}

export async function expireRateBuckets(db, now = Date.now()) {
  await db.delete(rateBuckets).where(lt(rateBuckets.bucket, new Date(now - 20 * minute)));
}

export async function claimJobs(db, now = new Date()) {
  return db.transaction(async (transaction) => {
    const petitionJob = alias(jobs, "petition_membership");
    const petitionListed = transaction.select({ id: petitionJob.id }).from(petitionJob).where(and(
      eq(petitionJob.signatureId, jobs.signatureId), eq(petitionJob.kind, "petition"), eq(petitionJob.state, "accepted"),
    ));
    const due = await transaction.select({ id: jobs.id }).from(jobs)
      .innerJoin(signatures, eq(jobs.signatureId, signatures.id))
      .where(and(
        eq(signatures.isTest, false), eq(jobs.state, "queued"), lte(jobs.nextAttemptAt, now),
        or(ne(jobs.kind, "newsletter"), exists(petitionListed)),
      ))
      .orderBy(jobs.nextAttemptAt).limit(12).for("update", { of: jobs, skipLocked: true });
    if (!due.length) return [];

    return transaction.update(jobs).set({
      attempts: sql`${jobs.attempts} + 1`,
      firstAttemptAt: sql`coalesce(${jobs.firstAttemptAt}, ${now.toISOString()}::timestamptz)`,
      nextAttemptAt: new Date(now.getTime() + 90_000),
    }).where(inArray(jobs.id, due.map((job) => job.id))).returning();
  });
}

export async function deliveryRecipient(db, job) {
  const [recipient] = await db.select({ email: signatures.email, firstName: signatures.firstName, consentId: consents.signatureId }).from(signatures)
    .leftJoin(consents, eq(consents.signatureId, signatures.id))
    .where(and(
      eq(signatures.id, job.signatureId), eq(signatures.isTest, false),
      job.kind === "newsletter" ? eq(consents.signatureId, job.signatureId) : undefined,
    ));
  return recipient && { email: recipient.email, firstName: recipient.firstName, optIn: Boolean(recipient.consentId) };
}

export async function finishJob(db, job, result) {
  await db.update(jobs).set(result).where(and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts)));
}
