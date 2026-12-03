import { brevoRequest } from "../petition/brevo.mjs";

const newsletterListId = 6;

export async function subscribeContact(apiKey, { email, firstName }, fetcher) {
  const lookup = await brevoRequest(apiKey, `/contacts/${encodeURIComponent(email)}?identifierType=email_id`, undefined, fetcher);
  if (lookup.status === 404) {
    const created = await brevoRequest(apiKey, "/contacts", {
      email, attributes: { FIRSTNAME: firstName }, listIds: [newsletterListId], updateEnabled: false,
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
  if (contact.listIds.includes(newsletterListId)) return "subscribed";

  const added = await brevoRequest(apiKey, `/contacts/lists/${newsletterListId}/contacts/add`, { emails: [email] }, fetcher);
  if (!added.ok) throw new Error("Brevo did not update the newsletter list");
  const result = await added.json();
  if (!Array.isArray(result?.contacts?.success) || !result.contacts.success.some((address) => address.toLowerCase() === email)) {
    throw new Error("Brevo did not confirm newsletter membership");
  }
  return "subscribed";
}
