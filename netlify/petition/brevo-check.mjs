import { randomUUID } from "node:crypto";
import { brevoRequest, confirmationMessage, getBrevoConfig, SENDER } from "./brevo.mjs";

const senderDomain = SENDER.email.split("@")[1];

function status(flag) {
  return flag === true ? "ja" : flag === false ? "nein" : "nicht bestätigt";
}

export async function checkBrevo(env, fetcher = fetch) {
  const config = getBrevoConfig(env);
  if (!config || config.petitionListId !== 5 || config.newsletterListId !== 6) {
    return ["Abgebrochen: Brevo-Schlüssel und die konfigurierten Listen 5 und 6 sind erforderlich."];
  }

  const checks = [
    { label: "Petitionsliste 5 (Lesezugriff)", path: `/contacts/lists/${config.petitionListId}` },
    { label: "Newsletterliste 6 (Lesezugriff)", path: `/contacts/lists/${config.newsletterListId}` },
    {
      label: "Absender Stefan",
      path: "/senders",
      describe: ({ senders }) => {
        const sender = senders?.find(({ email }) => email?.toLowerCase() === SENDER.email);
        return sender ? `aktiv: ${status(sender.active)}` : "nicht gefunden";
      },
    },
    {
      label: "Absenderdomain",
      path: `/senders/domains/${senderDomain}`,
      describe: ({ domain, verified, authenticated }) => domain?.toLowerCase() === senderDomain
        ? `verifiziert: ${status(verified)}, authentifiziert: ${status(authenticated)}`
        : "nicht bestätigt",
    },
    {
      label: "Transaktions-API (Brevo-Sandbox, ohne Versand)",
      path: "/smtp/email",
      body: confirmationMessage("preview@example.test", randomUUID(), { firstName: "Anna", sandbox: true }),
    },
  ];

  return Promise.all(checks.map(async ({ label, path, body, describe }) => {
    try {
      const response = await brevoRequest(config.apiKey, path, body, fetcher);
      if (!response.ok) return `${label}: nicht bestätigt (HTTP ${response.status}).`;
      return `${label}: ${describe ? describe(await response.json()) : "bestätigt"}.`;
    } catch {
      return `${label}: Prüfung nicht möglich.`;
    }
  }));
}
