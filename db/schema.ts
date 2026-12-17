import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

export const signatures = pgTable("petition_signatures", {
  id: uuid().defaultRandom().primaryKey(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  email: text().notNull(),
  ageGroup: text("age_group").$type<"under18" | "18-29" | "30-44" | "45-59" | "60plus">(),
  phone: text("phone"),
  signedAt: timestamp("signed_at", { withTimezone: true }).defaultNow().notNull(),
  isTest: boolean("is_test").notNull(),
}, (table) => [
  unique("petition_signature_email_per_mode").on(table.isTest, table.email),
  check("petition_signature_normalized_email", sql`${table.email} = lower(${table.email})`),
  check("petition_signature_valid_age_group", sql`${table.ageGroup} is null or ${table.ageGroup} in ('under18', '18-29', '30-44', '45-59', '60plus')`),
]);

export const consents = pgTable("petition_newsletter_consents", {
  signatureId: uuid("signature_id").primaryKey().references(() => signatures.id),
  grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  version: text().notNull(),
  wording: text().notNull(),
});

export const whatsappConsents = pgTable("petition_whatsapp_consents", {
  signatureId: uuid("signature_id").primaryKey().references(() => signatures.id),
  phone: text().notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  version: text().notNull(),
  wording: text().notNull(),
});

export const jobs = pgTable("petition_brevo_jobs", {
  id: uuid().defaultRandom().primaryKey(),
  signatureId: uuid("signature_id").notNull().references(() => signatures.id),
  kind: text().$type<"confirmation" | "petition" | "newsletter">().notNull(),
  state: text().$type<"queued" | "simulated" | "accepted" | "needs_review">().notNull(),
  attempts: integer().default(0).notNull(),
  firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
  result: text(),
}, (table) => [
  unique("petition_job_kind_per_signature").on(table.signatureId, table.kind),
  check("petition_job_valid_kind", sql`${table.kind} in ('confirmation', 'petition', 'newsletter')`),
  index("petition_jobs_due").on(table.nextAttemptAt).where(sql`${table.state} = 'queued'`),
]);

export const rateBuckets = pgTable("petition_rate_buckets", {
  bucket: timestamp({ withTimezone: true }).notNull(),
  fingerprint: text().notNull(),
  attempts: integer().default(1).notNull(),
}, (table) => [primaryKey({ columns: [table.bucket, table.fingerprint] })]);

export const newsletterSignups = pgTable("newsletter_signups", {
  isTest: boolean("is_test").notNull(),
  email: text().notNull(),
  firstName: text("first_name").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  version: text().notNull(),
  wording: text().notNull(),
  state: text().$type<"pending" | "simulated" | "subscribed" | "suppressed">().notNull(),
  retryAfter: timestamp("retry_after", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.isTest, table.email] }),
  check("newsletter_signup_normalized_email", sql`${table.email} = lower(${table.email})`),
  check("newsletter_signup_valid_state", sql`
    (${table.isTest} and ${table.state} = 'simulated' and ${table.retryAfter} is null)
    or (not ${table.isTest} and (
      (${table.state} = 'pending' and ${table.retryAfter} is not null)
      or (${table.state} in ('subscribed', 'suppressed') and ${table.retryAfter} is null)
    ))
  `),
]);

export const newsletterRateBuckets = pgTable("newsletter_rate_buckets", {
  bucket: timestamp({ withTimezone: true }).notNull(),
  fingerprint: text().notNull(),
  attempts: integer().default(1).notNull(),
}, (table) => [primaryKey({ columns: [table.bucket, table.fingerprint] })]);

export const donationWallMessages = pgTable("donation_wall_messages", {
  id: uuid().defaultRandom().primaryKey(),
  displayName: text("display_name"),
  message: text().notNull(),
  anonymous: boolean().default(false).notNull(),
  noteStyle: text("note_style"),
  fontStyle: text("font_style"),
  editTokenHash: text("edit_token_hash"),
  heartCount: integer("heart_count").default(0).notNull(),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index("donation_wall_messages_created").on(table.createdAt)]);

export const donationWallLikes = pgTable("donation_wall_likes", {
  messageId: uuid("message_id").notNull().references(() => donationWallMessages.id, { onDelete: "cascade" }),
  voterHash: text("voter_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [primaryKey({ columns: [table.messageId, table.voterHash] })]);

export const petitionSurveyAnswers = pgTable("petition_survey_answers", {
  signatureId: uuid("signature_id").primaryKey().references(() => signatures.id, { onDelete: "cascade" }),
  wishes: text(),
  childrenRelation: text("children_relation"),
  interests: text(),
  visitInterest: text("visit_interest"),
  donationInterest: text("donation_interest"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  brevoSyncedAt: timestamp("brevo_synced_at", { withTimezone: true }),
  revision: integer("revision").default(0).notNull(),
});
