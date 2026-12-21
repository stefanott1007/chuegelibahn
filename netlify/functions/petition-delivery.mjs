import { getPetitionDatabase } from "../../db/index.ts";
import { deliverDueJobs, getBrevoConfig, petitionMode } from "../petition/brevo.mjs";
import { expireRateBuckets } from "../petition/store.mjs";
import { syncPendingSurveyAnswers } from "../petition/survey-delivery.mjs";

export default async function reconcilePetitionJobs(_request, context) {
  if (petitionMode(context.deploy) !== "live") return;
  const db = getPetitionDatabase();
  await expireRateBuckets(db);
  await deliverDueJobs(db, getBrevoConfig(process.env));
  await syncPendingSurveyAnswers(db, process.env.BREVO_API_KEY);
}

// Scheduled reconciliation paused; restore its schedule when petition reopens.
