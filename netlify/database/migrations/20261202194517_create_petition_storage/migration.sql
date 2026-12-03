CREATE TABLE "petition_newsletter_consents" (
	"signature_id" uuid PRIMARY KEY,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" text NOT NULL,
	"wording" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "petition_brevo_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"signature_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"first_attempt_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" text,
	CONSTRAINT "petition_job_kind_per_signature" UNIQUE("signature_id","kind")
);
--> statement-breakpoint
CREATE TABLE "petition_rate_buckets" (
	"bucket" timestamp with time zone,
	"fingerprint" text,
	"attempts" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "petition_rate_buckets_pkey" PRIMARY KEY("bucket","fingerprint")
);
--> statement-breakpoint
CREATE TABLE "petition_signatures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"email" text NOT NULL,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_test" boolean NOT NULL,
	CONSTRAINT "petition_signature_email_per_mode" UNIQUE("is_test","email"),
	CONSTRAINT "petition_signature_normalized_email" CHECK ("email" = lower("email"))
);
--> statement-breakpoint
CREATE INDEX "petition_jobs_due" ON "petition_brevo_jobs" ("next_attempt_at") WHERE "state" = 'queued';--> statement-breakpoint
ALTER TABLE "petition_newsletter_consents" ADD CONSTRAINT "petition_newsletter_consents_JU31AjGv5AaK_fkey" FOREIGN KEY ("signature_id") REFERENCES "petition_signatures"("id");--> statement-breakpoint
ALTER TABLE "petition_brevo_jobs" ADD CONSTRAINT "petition_brevo_jobs_signature_id_petition_signatures_id_fkey" FOREIGN KEY ("signature_id") REFERENCES "petition_signatures"("id");