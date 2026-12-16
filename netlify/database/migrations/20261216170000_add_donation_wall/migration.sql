CREATE TABLE "donation_wall_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "display_name" text,
  "message" text NOT NULL,
  "anonymous" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX "donation_wall_messages_created" ON "donation_wall_messages" ("created_at" DESC);