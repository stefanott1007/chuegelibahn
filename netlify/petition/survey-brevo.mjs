// Petition survey preferences are stored as separate text attributes on existing
// Waldspiel Winti Brevo contacts. This does not subscribe anyone to list 6.
const attributeNames = {
  wishes: "WSW_SPIEL_WUENSCHE",
  children_relation: "WSW_BEZUG_KINDER",
  interests: "WSW_INTERESSEN",
  visit_interest: "WSW_BESUCH_INTERESSE",
  donation_interest: "WSW_SPENDEN_INTERESSE",
};
const labels = {
  wishes: {
    "naturnahe-spielorte": "Mehr naturnahe Spielmöglichkeiten",
    "natur-entdecken": "Natur spielerisch entdecken",
    bewegen: "Bewegen, Klettern und Balancieren",
    fantasie: "Fantasie und eigene Abenteuer",
  },
  children_relation: {
    "eigene-kinder": "Eigene Kinder",
    enkelkinder: "Enkelkinder",
    "freunde-mit-kindern": "Freunde mit Kindern",
    beruflich: "Beruflicher Bezug zu Kindern",
    "kein-direkter-bezug": "Kein direkter Bezug zu Kindern",
  },
  interests: {
    "natur-tiere": "Natur und Tiere",
    umweltschutz: "Umwelt- und Klimaschutz",
    familienausfluege: "Familienausflüge und Naturerlebnisse",
    spielideen: "Spielideen für draussen",
    winterthur: "Lokale Projekte in Winterthur",
  },
  visit_interest: {
    ja: "Ja, sicher",
    vielleicht: "Vielleicht",
    "eher-nicht": "Eher nicht",
    "keine-kinder-idee-gut": "Keine Kinder, Idee gefällt mir",
  },
  donation_interest: { ja: "Ja, möchte mithelfen", nein: "Nein, danke" },
};
const base = "https://api.brevo.com/v3";
const timeout = () => AbortSignal.timeout(8000);

async function request(apiKey, path, { method = "GET", body } = {}, fetcher = fetch) {
  return fetcher(base + path, {
    method,
    headers: { "api-key": apiKey, accept: "application/json", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error",
    signal: timeout(),
  });
}

export function surveyAttribute(question, answer) {
  const name = attributeNames[question];
  if (!name || answer === null) return {};
  const values = Array.isArray(answer) ? answer : [answer];
  if (!values.length) return {};
  return { [name]: values.map((value) => labels[question][value]).join(" | ") };
}

export async function syncSurveyAnswer(apiKey, email, question, answer, fetcher = fetch) {
  const attributes = surveyAttribute(question, answer);
  if (!Object.keys(attributes).length) return true;

  // A missing attribute must never be silently ignored by Brevo.
  // Only provision the one field being updated; other contact fields stay untouched.
  const fields = await request(apiKey, "/contacts/attributes", {}, fetcher);
  if (!fields.ok) return false;
  const existing = await fields.json();
  const normal = existing.attributes?.normal ?? [];
  for (const name of Object.keys(attributes)) {
    if (!normal.some((item) => item.name === name && item.type === "text")) {
      if (normal.some((item) => item.name === name)) return false;
      const made = await request(apiKey, "/contacts/attributes/normal/" + name, {
        method: "POST", body: { type: "text" },
      }, fetcher);
      // Another concurrent petition response might have created the same field.
      if (!made.ok && made.status !== 400 && made.status !== 409) return false;
    }
  }
  // The petition list is intentional; never add to the newsletter list.
  const response = await request(apiKey, "/contacts", {
    method: "POST", body: { email, listIds: [5], updateEnabled: true, attributes },
  }, fetcher);
  return response.ok;
}
