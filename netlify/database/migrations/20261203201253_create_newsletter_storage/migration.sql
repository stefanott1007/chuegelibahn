CREATE TABLE "newsletter_rate_buckets" (
	"bucket" timestamp with time zone,
	"fingerprint" text,
	"attempts" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "newsletter_rate_buckets_pkey" PRIMARY KEY("bucket","fingerprint")
);
--> statement-breakpoint
CREATE TABLE "newsletter_signups" (
	"is_test" boolean,
	"email" text,
	"first_name" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" text NOT NULL,
	"wording" text NOT NULL,
	"state" text NOT NULL,
	"retry_after" timestamp with time zone,
	CONSTRAINT "newsletter_signups_pkey" PRIMARY KEY("is_test","email"),
	CONSTRAINT "newsletter_signup_normalized_email" CHECK ("email" = lower("email")),
	CONSTRAINT "newsletter_signup_valid_state" CHECK (
    ("is_test" and "state" = 'simulated' and "retry_after" is null)
    or (not "is_test" and (
      ("state" = 'pending' and "retry_after" is not null)
      or ("state" in ('subscribed', 'suppressed') and "retry_after" is null)
    ))
  )
);
