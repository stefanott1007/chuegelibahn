CREATE TABLE "petition_survey_answers" (
 "signature_id" uuid PRIMARY KEY REFERENCES "petition_signatures"("id") ON DELETE CASCADE,
 "wishes" text,
 "children_relation" text,
 "interests" text,
 "visit_interest" text,
 "donation_interest" text,
 "updated_at" timestamptz NOT NULL DEFAULT now()
);