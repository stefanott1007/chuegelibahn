import { and, eq, isNull } from "drizzle-orm";
import { petitionSurveyAnswers, signatures } from "../../db/schema.ts";
import { syncSurveyAnswers } from "./survey-brevo.mjs";

// Keep survey completion independent from Brevo availability.
// An hourly reconciler sends anything that could not be sent immediately.
export async function syncPendingSurveyAnswers(db, apiKey, fetcher = fetch, signatureId = null) {
  if (!apiKey) return 0;
  const due = await db.select({ answers: petitionSurveyAnswers, email: signatures.email })
    .from(petitionSurveyAnswers)
    .innerJoin(signatures, eq(signatures.id, petitionSurveyAnswers.signatureId))
    .where(and(
      isNull(petitionSurveyAnswers.brevoSyncedAt),
      eq(signatures.isTest, false),
      signatureId ? eq(signatures.id, signatureId) : undefined,
    ))
    .orderBy(petitionSurveyAnswers.updatedAt)
    .limit(signatureId ? 1 : 12);
  let completed = 0;
  for (const { answers, email } of due) {
    let success = false;
    try {
      success = await syncSurveyAnswers(apiKey, email, answers, fetcher);
    } catch {
      console.error("Survey Brevo delivery temporarily unavailable");
    }
    if (success) {
      await db.update(petitionSurveyAnswers).set({ brevoSyncedAt: new Date() })
        .where(and(
          eq(petitionSurveyAnswers.signatureId, answers.signatureId),
          eq(petitionSurveyAnswers.updatedAt, answers.updatedAt),
          isNull(petitionSurveyAnswers.brevoSyncedAt),
        ));
      completed++;
    }
  }
  return completed;
}
