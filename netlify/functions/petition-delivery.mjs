import { getPetitionDatabase } from "../../db/index.ts";
import { deliverDueJobs, getBrevoConfig, petitionMode } from "../petition/brevo.mjs";
import { expireRateBuckets } from "../petition/store.mjs";

export default async function reconcilePetitionJobs(_request, context) {
  if (petitionMode(context.deploy) !== "live") return;
  const db = getPetitionDatabase();
  await expireRateBuckets(db);
  await deliverDueJobs(db, getBrevoConfig(process.env));
}

export const config = { schedule: "*/15 * * * *" };
