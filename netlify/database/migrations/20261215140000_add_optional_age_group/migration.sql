ALTER TABLE "petition_signatures" ADD COLUMN "age_group" text;
--> statement-breakpoint
ALTER TABLE "petition_signatures" ADD CONSTRAINT "petition_signature_valid_age_group" CHECK ("age_group" IS NULL OR "age_group" IN ('under18', '18-29', '30-44', '45-59', '60plus'));
