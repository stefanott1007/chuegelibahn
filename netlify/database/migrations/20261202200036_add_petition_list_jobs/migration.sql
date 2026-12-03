ALTER TABLE "petition_brevo_jobs" ADD CONSTRAINT "petition_job_valid_kind" CHECK ("kind" in ('confirmation', 'petition', 'newsletter'));
--> statement-breakpoint
INSERT INTO "petition_brevo_jobs" ("signature_id", "kind", "state")
SELECT "id", 'petition', CASE WHEN "is_test" THEN 'simulated' ELSE 'queued' END
FROM "petition_signatures"
ON CONFLICT ("signature_id", "kind") DO NOTHING;
