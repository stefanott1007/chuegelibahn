CREATE TABLE "petition_whatsapp_consents" (
  "signature_id" uuid PRIMARY KEY NOT NULL REFERENCES "petition_signatures"("id"),
  "phone" text NOT NULL,
  "granted_at" timestamp with time zone DEFAULT now() NOT NULL,
  "version" text NOT NULL,
  "wording" text NOT NULL
);
