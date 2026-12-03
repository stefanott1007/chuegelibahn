import { createHash } from "node:crypto";
import { and, eq, lt, lte, sql } from "drizzle-orm";
import { newsletterRateBuckets, newsletterSignups } from "../../db/schema.ts";

export const CONSENT_VERSION = "2026-12-03.1";
export const CONSENT_WORDING = "Ich möchte freiwillig E-Mail-Updates von Waldspiel Winti erhalten.";

const signupKey = [newsletterSignups.isTest, newsletterSignups.email];
const minute = 60_000;

export async function allowSubmission(db, ip, isTest, now = Date.now()) {
  const scope = isTest ? "preview" : "live";
  const networkWindow = new Date(Math.floor(now / (10 * minute)) * 10 * minute);
  const network = createHash("sha256").update(`${scope}:${networkWindow.toISOString()}:${ip}`).digest("hex");
  const global = `${scope}-total`;
  const [local] = await incrementBucket(db, networkWindow, network);
  if (local.attempts > 8) return false;

  const [total] = await incrementBucket(db, new Date(Math.floor(now / minute) * minute), global);
  await db.delete(newsletterRateBuckets).where(lt(newsletterRateBuckets.bucket, new Date(now - 20 * minute)));
  return total.attempts <= 60;
}

function incrementBucket(db, bucket, fingerprint) {
  return db.insert(newsletterRateBuckets).values({ bucket, fingerprint })
    .onConflictDoUpdate({
      target: [newsletterRateBuckets.bucket, newsletterRateBuckets.fingerprint],
      set: { attempts: sql`${newsletterRateBuckets.attempts} + 1` },
    }).returning({ attempts: newsletterRateBuckets.attempts });
}

export async function claimSignup(db, input, isTest, now = new Date()) {
  const retryAfter = isTest ? null : new Date(now.getTime() + minute);
  const insert = db.insert(newsletterSignups).values({
    ...input, isTest, version: CONSENT_VERSION, wording: CONSENT_WORDING,
    state: isTest ? "simulated" : "pending", retryAfter,
  });
  if (isTest) {
    await insert.onConflictDoNothing({ target: signupKey });
    return { state: "simulated" };
  }

  const [claimed] = await insert.onConflictDoUpdate({
    target: signupKey, set: { retryAfter },
    setWhere: and(eq(newsletterSignups.state, "pending"), lte(newsletterSignups.retryAfter, now)),
  }).returning();
  if (claimed) return { state: "claimed", signup: claimed };

  const [existing] = await db.select({ state: newsletterSignups.state }).from(newsletterSignups)
    .where(and(eq(newsletterSignups.isTest, false), eq(newsletterSignups.email, input.email)));
  return { state: existing.state };
}

export async function finishSignup(db, signup, state) {
  await db.update(newsletterSignups).set({ state, retryAfter: state === "pending" ? new Date() : null })
    .where(and(eq(newsletterSignups.isTest, false), eq(newsletterSignups.email, signup.email),
      eq(newsletterSignups.state, "pending"), eq(newsletterSignups.retryAfter, signup.retryAfter)));
}
