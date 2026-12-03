import type { Config } from "@netlify/server";
import { getPetitionDatabase } from "../../db/index.ts";
import { createPetitionHandler } from "../petition/http.mjs";

export default createPetitionHandler(getPetitionDatabase);

export const config: Config = { path: "/api/petition" };
