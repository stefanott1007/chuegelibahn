import { createHash } from "node:crypto";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { donationWallMessages, rateBuckets } from "../../db/schema.ts";

const noStore = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const limit = 80;

function response(status, data, headers = {}) {
  return Response.json(data, { status, headers: { ...noStore, ...headers } });
}
function validString(value, max) {
  return typeof value === "string" && value.length <= max && !/[\p{Cc}<>]/u.test(value);
}

export function createWallHandler(getDatabase) {
  return async function handleWall(request, context) {
    try {
      if (request.method === "GET") {
        const page = Number(new URL(request.url).searchParams.get("page") || "0");
        if (!Number.isSafeInteger(page) || page < 0 || page > 100) return response(400, { message: "Ungültige Seite." });
        const rows = await getDatabase().select({
          id: donationWallMessages.id,
          name: donationWallMessages.displayName,
          message: donationWallMessages.message,
          anonymous: donationWallMessages.anonymous,
          createdAt: donationWallMessages.createdAt,
        }).from(donationWallMessages).orderBy(desc(donationWallMessages.createdAt), desc(donationWallMessages.id)).limit(limit + 1).offset(page * limit);
        return response(200, { messages: rows.slice(0, limit).map((row) => ({
          id: row.id, name: row.anonymous ? "Anonym" : row.name || "Anonym",
          message: row.message, createdAt: row.createdAt,
        })), hasMore: rows.length > limit });
      }
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...noStore, allow: "GET, POST" } });
      if (context.deploy?.context !== "production" || !context.deploy?.published) return response(503, { message: "Die Pinnwand ist noch nicht freigeschaltet." });
      const url = new URL(request.url);
      if (request.headers.get("origin") !== url.origin || request.headers.get("content-type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded") return response(403, { message: "Bitte verwende das Formular auf unserer Website." });
      const raw = await request.text();
      if (raw.length > 1500) return response(400, { message: "Die Botschaft ist zu lang." });
      const fields = new URLSearchParams(raw);
      if ([...fields.keys()].some((key) => !["name", "message", "anonymous", "publish", "website", "flow"].includes(key) || fields.getAll(key).length !== 1)) return response(400, { message: "Ungültige Angaben." });
      if (fields.get("website")) return response(200, { ok: true });
      if (fields.get("publish") !== "yes" || fields.get("flow") !== "spende-erfolgreich") return response(400, { message: "Bitte bestätige die öffentliche Veröffentlichung." });
      const message = (fields.get("message") || "").trim().normalize("NFC");
      const name = (fields.get("name") || "").trim().normalize("NFC");
      const anonymous = fields.get("anonymous") === "yes";
      if (!validString(message, 350) || message.length < 2 || !validString(name, 80) || ![null, "yes"].includes(fields.get("anonymous"))) return response(400, { message: "Bitte überprüfe deine Botschaft." });
      const db = getDatabase();
      const now = Date.now(), bucket = new Date(Math.floor(now / 600000) * 600000);
      const hash = createHash("sha256").update("donation-wall:"+bucket.toISOString()+":"+(context.ip || "unknown")).digest("hex");
      const [rate] = await db.insert(rateBuckets).values({ bucket, fingerprint: hash }).onConflictDoUpdate({
        target: [rateBuckets.bucket, rateBuckets.fingerprint], set: { attempts: sql`${rateBuckets.attempts} + 1` },
      }).returning({ attempts: rateBuckets.attempts });
      if (rate.attempts > 2) return response(429, { message: "Bitte versuche es später nochmals." });
      const [saved] = await db.insert(donationWallMessages).values({
        displayName: anonymous ? null : name || null, anonymous, message,
      }).returning({ id: donationWallMessages.id });
      return response(201, { ok: true, id: saved.id });
    } catch {
      console.error("Donation wall: request failed");
      return response(503, { message: "Die Pinnwand ist vorübergehend nicht erreichbar." });
    }
  };
}
