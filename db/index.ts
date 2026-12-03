import { getDatabase } from "@netlify/database";
import { drizzle } from "drizzle-orm/netlify-db";

let database: ReturnType<typeof drizzle> | undefined;

export function getPetitionDatabase() {
  database ??= drizzle({ client: getDatabase() });
  return database;
}
