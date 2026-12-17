ALTER TABLE "petition_survey_answers" ADD COLUMN "brevo_synced_at" timestamptz;
CREATE INDEX "survey_brevo_pending" ON "petition_survey_answers" ("updated_at") WHERE "brevo_synced_at" IS NULL;
