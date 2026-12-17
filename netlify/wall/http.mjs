import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { and, count, desc, eq, sql } from "drizzle-orm";
import { donationWallLikes, donationWallMessages, rateBuckets } from "../../db/schema.ts";

const baseHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const pageSize = 18;
const toneList = ["sunny", "mint", "peach", "sky", "lilac", "cream"];
const fontList = ["hand", "marker", "serif"];
const tones = new Set(toneList);
const fonts = new Set(fontList);
// Each note receives an independently chosen, persistent pastel color and handwriting font.
export function randomNoteTheme(pick = (length) => randomInt(length)) {
  return { noteStyle: toneList[pick(toneList.length)], fontStyle: fontList[pick(fontList.length)] };
}
const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const hash = (v) => createHash("sha256").update(v).digest("hex");
const reply = (status, data, headers = {}) => Response.json(data, { status, headers: { ...baseHeaders, ...headers } });
function cleanText(value, max) {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\r\n?/g, "\n").trim().normalize("NFC");
  if (normalized.length > max || /[\u0000-\u0009\u000B-\u001F\u007F<>]/u.test(normalized)) return null;
  return normalized;
}
function validContent(fields) {
  const message = cleanText(fields.get("message"), 350);
  const name = cleanText(fields.get("name") ?? "", 80);
  const anonymous = fields.get("anonymous") === "yes";
  // Older cached forms may still send a style and font. Validate, then ignore them.
  const noteStyle = fields.get("style");
  const fontStyle = fields.get("font");
  if (!message || message.length < 2 || name === null || (!anonymous && !name) ||
      ![null, "yes"].includes(fields.get("anonymous")) ||
      (noteStyle !== null && !tones.has(noteStyle)) ||
      (fontStyle !== null && !fonts.has(fontStyle))) return null;
  return { displayName: anonymous ? null : name, anonymous, message };
}
async function limited(db, context, category, maximum) {
  const now = Date.now();
  const bucket = new Date(Math.floor(now / 600000) * 600000);
  const fingerprint = hash("donation-wall:" + category + ":" + bucket.toISOString() + ":" + (context.ip || "unknown"));
  const [row] = await db.insert(rateBuckets).values({ bucket, fingerprint }).onConflictDoUpdate({
    target: [rateBuckets.bucket, rateBuckets.fingerprint], set: { attempts: sql`${rateBuckets.attempts} + 1` },
  }).returning({ attempts: rateBuckets.attempts });
  return row.attempts <= maximum;
}
export function createWallHandler(getDatabase) {
  return async function handleWall(request, context) {
    try {
      const url = new URL(request.url);
      if (request.method === "GET") {
        const raw = url.searchParams.get("page") || "0";
        if (!/^(0|[1-9]\d{0,2})$/.test(raw) || Number(raw) > 100) return reply(400, { message: "Ungültige Seite." });
        const page = Number(raw), db = getDatabase();
        const [rows, [total]] = await Promise.all([
          db.select({
            id: donationWallMessages.id, name: donationWallMessages.displayName,
            message: donationWallMessages.message, anonymous: donationWallMessages.anonymous,
            noteStyle: donationWallMessages.noteStyle, fontStyle: donationWallMessages.fontStyle,
            hearts: donationWallMessages.heartCount, editedAt: donationWallMessages.editedAt,
            createdAt: donationWallMessages.createdAt,
          }).from(donationWallMessages).orderBy(desc(donationWallMessages.createdAt), desc(donationWallMessages.id))
            .limit(pageSize + 1).offset(page * pageSize),
          db.select({ total: count() }).from(donationWallMessages),
        ]);
        return reply(200, {
          messages: rows.slice(0, pageSize).map((row) => ({
            id: row.id, name: row.anonymous ? "Anonym" : row.name || "Anonym",
            message: row.message, noteStyle: row.noteStyle, fontStyle: row.fontStyle,
            hearts: row.hearts, createdAt: row.createdAt, editedAt: row.editedAt,
          })),
          total: Number(total.total), hasMore: rows.length > pageSize,
        }, url.searchParams.get("fresh") === "1" ? {} :
          { "Netlify-CDN-Cache-Control": "public, max-age=60, stale-while-revalidate=30" });
      }

      if (request.method !== "POST")
        return new Response(null, { status: 405, headers: { ...baseHeaders, allow: "GET, POST" } });
      if (context.deploy?.context !== "production" || !context.deploy?.published)
        return reply(503, { message: "Die Pinnwand ist noch nicht freigeschaltet." });
      if (request.headers.get("origin") !== url.origin ||
          request.headers.get("content-type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded")
        return reply(403, { message: "Bitte verwende das Formular auf unserer Website." });
      const raw = await request.text();
      if (raw.length > 2100) return reply(400, { message: "Die Anfrage ist zu lang." });
      const fields = new URLSearchParams(raw);
      if ([...fields.keys()].some((key) => fields.getAll(key).length !== 1))
        return reply(400, { message: "Ungültige Angaben." });
      const action = fields.get("action") || "create";
      const allowed = action === "create"
        ? ["action", "name", "message", "anonymous", "publish", "website", "flow", "style", "font"]
        : action === "edit" ? ["action", "id", "token", "name", "message", "anonymous", "style", "font"]
        : ["action", "id", "voter"];
      if (!["create", "edit", "heart", "unheart"].includes(action) ||
          [...fields.keys()].some((key) => !allowed.includes(key)))
        return reply(400, { message: "Ungültige Angaben." });
      const db = getDatabase();

      if (action === "create") {
        if (fields.get("website")) return reply(200, { ok: true });
        // Publishing is explicit in the button and short public-visibility notice.
        // Accept publish=yes from cached older forms but require no extra checkbox.
        if (fields.get("flow") !== "spende-erfolgreich" || ![null, "yes"].includes(fields.get("publish")))
          return reply(400, { message: "Bitte verwende das Formular auf der Dankesseite." });
        const content = validContent(fields);
        if (!content) return reply(400, { message: "Bitte überprüfe deine Botschaft." });
        if (!await limited(db, context, "create", 2))
          return reply(429, { message: "Bitte versuche es später nochmals." });
        const editToken = randomBytes(32).toString("hex");
        const [saved] = await db.insert(donationWallMessages).values({
          ...content, ...randomNoteTheme(), editTokenHash: hash(editToken),
        }).returning({ id: donationWallMessages.id });
        return reply(201, { ok: true, id: saved.id, editToken });
      }

      const id = fields.get("id");
      if (!isUuid(id)) return reply(400, { message: "Ungültige Botschaft." });
      if (action === "edit") {
        const token = fields.get("token");
        const content = validContent(fields);
        if (!token || !/^[0-9a-f]{64}$/.test(token) || !content)
          return reply(400, { message: "Bitte überprüfe deine Angaben." });
        if (!await limited(db, context, "edit", 8))
          return reply(429, { message: "Zu viele Änderungen. Bitte versuche es später nochmals." });
        const [original] = await db.select({ editTokenHash: donationWallMessages.editTokenHash })
          .from(donationWallMessages).where(eq(donationWallMessages.id, id));
        if (!original?.editTokenHash ||
            !timingSafeEqual(Buffer.from(original.editTokenHash, "hex"), Buffer.from(hash(token), "hex")))
          return reply(403, { message: "Dieser Bearbeitungslink ist nicht gültig." });
        const [updated] = await db.update(donationWallMessages)
          .set({ ...content, editedAt: new Date() })
          .where(and(eq(donationWallMessages.id, id), eq(donationWallMessages.editTokenHash, hash(token))))
          .returning({ id: donationWallMessages.id });
        return updated ? reply(200, { ok: true, id: updated.id }) : reply(409, { message: "Bitte lade die Seite neu." });
      }

      const voter = fields.get("voter");
      if (!isUuid(voter)) return reply(400, { message: "Ungültige Herz-Reaktion." });
      if (!await limited(db, context, "hearts", 25))
        return reply(429, { message: "Bitte versuche es später nochmals." });
      const voterHash = hash(voter);
      const hearts = await db.transaction(async (tx) => {
        const [exists] = await tx.select({ id: donationWallMessages.id })
          .from(donationWallMessages).where(eq(donationWallMessages.id, id));
        if (!exists) return null;
        let changed;
        if (action === "heart") {
          const inserted = await tx.insert(donationWallLikes).values({ messageId: id, voterHash })
            .onConflictDoNothing().returning({ messageId: donationWallLikes.messageId });
          changed = inserted.length > 0;
        } else {
          const removed = await tx.delete(donationWallLikes).where(and(
            eq(donationWallLikes.messageId, id), eq(donationWallLikes.voterHash, voterHash),
          )).returning({ messageId: donationWallLikes.messageId });
          changed = removed.length > 0;
        }
        const [row] = changed
          ? await tx.update(donationWallMessages).set({
            heartCount: action === "heart"
              ? sql.raw('"heart_count" + 1')
              : sql.raw('greatest(0, "heart_count" - 1)'),
          }).where(eq(donationWallMessages.id, id)).returning({ hearts: donationWallMessages.heartCount })
          : await tx.select({ hearts: donationWallMessages.heartCount })
            .from(donationWallMessages).where(eq(donationWallMessages.id, id));
        return row.hearts;
      });
      return hearts === null ? reply(404, { message: "Botschaft nicht gefunden." }) : reply(200, { ok: true, hearts });
    } catch (error) {
      // Never log private names, messages, tokens or request bodies.
      const sqlState = typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : "unknown";
      console.error("Community wall: request failed", { kind: error?.name || "Error", sqlState });
      return reply(503, { message: "Die Pinnwand ist vorübergehend nicht erreichbar." });
    }
  };
}
