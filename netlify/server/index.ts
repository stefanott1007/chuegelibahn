import type { Config, Context } from "@netlify/server";
import { getPetitionDatabase } from "../../db/index.ts";
import { createNewsletterHandler } from "../newsletter/http.mjs";
import { createUnsubscribeHandler } from "../newsletter/unsubscribe.mjs";
import { createPetitionHandler } from "../petition/http.mjs";
import { createSurveyHandler } from "../petition/survey.mjs";
import { createWallHandler } from "../wall/http.mjs";

const petition = createPetitionHandler(getPetitionDatabase);
const survey = createSurveyHandler(getPetitionDatabase);
const newsletter = createNewsletterHandler(getPetitionDatabase);
const wall = createWallHandler(getPetitionDatabase);
const unsubscribe = createUnsubscribeHandler(getPetitionDatabase);

export default function handleRequest(request: Request, context: Context) {
  const path = new URL(request.url).pathname;
  // Forms paused; originals preserved as drafts. Keep the donation wall live.
  if (["/api/petition", "/api/petition-survey", "/api/newsletter"].includes(path)) {
    return Response.json(
      { message: "Diese Anmeldung ist zurzeit pausiert." },
      { status: 410, headers: { "cache-control": "no-store" } },
    );
  }
  if (path === "/api/petition") return petition(request, context);
  if (path === "/api/petition-survey") return survey(request, context);
  if (path === "/api/newsletter") return newsletter(request, context);
  if (path === "/api/unsubscribe") return unsubscribe(request, context);
  if (path === "/api/wall") return wall(request, context);
  return new Response(null, { status: 404 });
}

export const config: Config = { path: ["/api/petition-survey", "/api/petition", "/api/newsletter", "/api/unsubscribe", "/api/wall"] };
