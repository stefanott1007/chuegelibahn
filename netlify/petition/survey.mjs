import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { petitionSurveyAnswers, signatures } from "../../db/schema.ts";
import { syncSurveyAnswer } from "./survey-brevo.mjs";

const noStore = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };
const questions = {
  wishes: ["naturnahe-spielorte", "natur-entdecken", "bewegen", "fantasie"],
  children_relation: ["eigene-kinder", "enkelkinder", "freunde-mit-kindern", "beruflich", "kein-direkter-bezug"],
  interests: ["natur-tiere", "umweltschutz", "familienausfluege", "spielideen", "winterthur"],
  visit_interest: ["ja", "vielleicht", "eher-nicht", "keine-kinder-idee-gut"],
  donation_interest: ["ja", "nein"],
};
const multi = new Set(["wishes", "interests"]);

function sign(secret, data) {
  return createHmac("sha256", secret).update("petition-survey-v1:" + data).digest("base64url");
}
export function surveyToken(id, secret, now = Date.now()) {
  if (!secret || !/^[\da-f-]{36}$/i.test(id)) return null;
  const payload = id + "." + Math.floor(now / 1000);
  return payload + "." + sign(secret, payload);
}
function parseToken(token, secret, now) {
  if (!secret || typeof token !== "string" || token.length > 200) return null;
  const pieces = token.split(".");
  if (pieces.length !== 3 || !/^[\da-f-]{36}$/i.test(pieces[0]) || !/^\d{10}$/.test(pieces[1])) return null;
  const time = Number(pieces[1]);
  if (time > Math.floor(now / 1000) + 60 || time < Math.floor(now / 1000) - 2 * 86400) return null;
  const expected = Buffer.from(sign(secret, pieces.slice(0, 2).join(".")));
  const received = Buffer.from(pieces[2]);
  return expected.length === received.length && timingSafeEqual(expected, received) ? pieces[0] : null;
}
function reply(status, data) {
  return Response.json(data, { status, headers: noStore });
}
export function createSurveyHandler(getDatabase, env = process.env, fetcher = fetch) {
  return async function survey(request, context) {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...noStore, allow: "POST" } });
    const deployed = context.deploy?.context === "production" && context.deploy.published;
    const preview = context.deploy?.context === "deploy-preview" || context.deploy?.context === "dev";
    if ((!deployed && !preview) || !env.BREVO_API_KEY) return reply(503, { message: "Die Umfrage ist gerade nicht verfügbar." });
    if (request.headers.get("origin") !== new URL(request.url).origin ||
        request.headers.get("content-type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded") {
      return reply(403, { message: "Bitte verwende die Umfrage auf unserer Website." });
    }
    const raw = await request.text();
    if (raw.length > 1200) return reply(400, { message: "Die Eingabe ist zu lang." });
    const fields = new URLSearchParams(raw);
    if ([...fields.keys()].some((key) => !["token", "question", "answer"].includes(key) || fields.getAll(key).length !== 1)) return reply(400, { message: "Ungültige Angaben." });
    const id = parseToken(fields.get("token"), env.BREVO_API_KEY, Date.now());
    if (!id) return reply(403, { message: "Der Link zur Umfrage ist nicht mehr gültig." });
    const question = fields.get("question");
    if (!Object.hasOwn(questions, question)) return reply(400, { message: "Ungültige Frage." });
    let answer;
    try { answer = JSON.parse(fields.get("answer") || "null"); } catch { return reply(400, { message: "Ungültige Antwort." }); }
    const allowed = questions[question];
    const valid = answer === null || (multi.has(question)
      ? Array.isArray(answer) && answer.length <= allowed.length && new Set(answer).size === answer.length && answer.every((x) => allowed.includes(x))
      : typeof answer === "string" && allowed.includes(answer));
    if (!valid) return reply(400, { message: "Ungültige Antwort." });
    try {
      const db = getDatabase();
      const [signed] = await db.select({ id: signatures.id, email: signatures.email }).from(signatures).where(and(eq(signatures.id, id), eq(signatures.isTest, preview)));
      if (!signed) return reply(403, { message: "Diese Umfrage ist nicht mehr verfügbar." });
      const value = answer === null ? null : JSON.stringify(answer);
      const columns = { wishes: "wishes", children_relation: "childrenRelation", interests: "interests", visit_interest: "visitInterest", donation_interest: "donationInterest" };
      const key = columns[question];
      await db.insert(petitionSurveyAnswers).values({ signatureId: id, [key]: value })
        .onConflictDoUpdate({ target: petitionSurveyAnswers.signatureId, set: { [key]: value, updatedAt: sql`now()` } });
      // Preview never reaches Brevo. If syncing fails, keep the stored answer
      // and let the respondent retry without losing the selected option.
      if (!preview && answer !== null && !(Array.isArray(answer) && answer.length === 0)) {
        const synchronized = await syncSurveyAnswer(env.BREVO_API_KEY, signed.email, question, answer, fetcher);
        if (!synchronized) return reply(503, { message: "Deine Antwort ist gespeichert, aber noch nicht in Brevo angekommen. Bitte versuche es nochmals." });
      }
      return reply(200, { ok: true });
    } catch {
      console.error("Petition survey: answers could not be saved");
      return reply(503, { message: "Die Antwort konnte nicht gespeichert werden. Bitte versuche es nochmals." });
    }
  };
}
