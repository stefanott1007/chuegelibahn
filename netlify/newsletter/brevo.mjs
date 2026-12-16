import { brevoRequest, petitionContactAttributes } from "../petition/brevo.mjs";

const newsletterListId = 6;

export async function subscribeContact(apiKey, { email, firstName, phone, ageGroup }, fetcher) {
  const attributes = petitionContactAttributes({ firstName, lastName: undefined, phone, ageGroup });
  delete attributes.NACHNAME;
  const lookup = await brevoRequest(apiKey, `/contacts/${encodeURIComponent(email)}?identifierType=email_id`, undefined, fetcher);
  if (lookup.status === 404) {
    const created = await brevoRequest(apiKey, "/contacts", {
      email, attributes, listIds: [newsletterListId], updateEnabled: false,
    }, fetcher);
    if (!created.ok) throw new Error("Brevo did not create the newsletter contact");
    return "subscribed";
  }
  if (!lookup.ok) throw new Error("Brevo contact lookup failed");

  const contact = await lookup.json();
  if (contact?.emailBlacklisted === true) return "suppressed";
  if (contact?.emailBlacklisted !== false || !Array.isArray(contact.listIds) ||
    (contact.listUnsubscribed !== undefined && !Array.isArray(contact.listUnsubscribed))) {
    throw new Error("Brevo did not return the contact subscription status");
  }
  if (contact.listUnsubscribed?.includes(newsletterListId)) return "suppressed";
  // Do not rewrite unrelated contact fields or re-subscribe anyone who opted out.
  const updated = await fetcher(`https://api.brevo.com/v3/contacts/${encodeURIComponent(email)}?identifierType=email_id`, {
    method: "PUT",
    headers: { "api-key": apiKey, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ attributes }),
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (!updated.ok) throw new Error("Brevo did not update newsletter contact attributes");
  if (contact.listIds.includes(newsletterListId)) return "subscribed";

  const added = await brevoRequest(apiKey, `/contacts/lists/${newsletterListId}/contacts/add`, { emails: [email] }, fetcher);
  if (!added.ok) throw new Error("Brevo did not update the newsletter list");
  const result = await added.json();
  if (!Array.isArray(result?.contacts?.success) || !result.contacts.success.some((address) => address.toLowerCase() === email)) {
    throw new Error("Brevo did not confirm newsletter membership");
  }
  return "subscribed";
}
