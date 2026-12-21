# Kügelibahn Winti

A static website using HTML, CSS and JavaScript, with a Netlify Server and Netlify Database for the petition and newsletter.

## Files


- `index.html` — project overview
- `petition.html` — petition form and database-backed count
- `newsletter.html` — standalone newsletter signup
- `spenden.html` — donation demo
- `transparenz.html` — project status, budget and FAQ
- `styles.css` — shared styling, including responsive layouts
- `script.js` — mobile menu, petition submission, donation demo and sharing
- `netlify/server/` and `netlify/petition/` — petition API, validation, storage and Brevo queue
- `bilder/` and `videoplayback.mp4` — existing media

Each HTML page is a complete document. The header, sharing section and footer are repeated deliberately so the site works on any static host without templates or JavaScript-rendered content. When editing these shared sections, update all four pages.

Navigation uses ordinary page links. The original native “Mehr zum Projektstand” button uses JavaScript to navigate while retaining its browser appearance. Previously shared hash links (`/#petition`, `/#spenden`, `/#transparenz`) redirect to the corresponding page.

## Newsletter preview and release

Open `/newsletter.html` in a Netlify Deploy Preview and use a fictional name and an address ending in `@example.test`. Submit with the consent box checked, then repeat with different email capitalisation. Both submissions get a friendly confirmation, but only one simulated consent is stored. Try again without consent or with a different domain to verify rejection. The preview never calls Brevo, even when its credentials are present. `npm test` also checks live-mode behavior with a stub, including the handling of unsubscribed contacts and the existing confirmation-email link.

The public form stays closed until explicitly approved for release. After approval, set `NEWSLETTER_LIVE_ENABLED` to `true` only for production runtime; live mode also requires a published production deploy and the existing Brevo credential and newsletter list ID (6). Before release, confirm that Brevo retains the opt-out status for historical unsubscribes, that campaigns exclude unsubscribed contacts, and that any list-entry automations are intended. If an opt-out was recorded only by removing or deleting the contact, restore it as a suppression in Brevo before release; the API cannot infer an opt-out absent from its records. The signup route only writes to list 6 and does not send confirmation emails or modify existing contact attributes. Failed syncs remain pending and can be retried by submitting the same address again; the original consent is preserved and Brevo is checked before any retry.

## Safely testing the petition

Use Node 24 and run `npm ci` followed by `npm test`. The tests use a disposable PostgreSQL instance and stub Brevo requests; they do not touch the project database, send emails or create contacts.

In a Netlify Deploy Preview, open `/petition`. Use fictional names and two different addresses ending in `@example.test`. Submit one with the box unchecked and one with the box checked. The count should increase by two and remain the same after reloading. Resubmit one address with different capitalisation: the count must not change. Other domains are rejected. Open the browser network panel to confirm submission uses `POST` and the URL contains no form values. Repeat with JavaScript disabled to check the native fallback. Test signatures live on the preview database branch and are excluded from the production count. Preview jobs are permanently simulated: no Brevo requests are made, even if production credentials are present.

## Before enabling production

1. Keep `PETITION_LIVE_ENABLED` unset during checks. The petition list records all signers and is never a marketing audience. In Brevo, check every newsletter campaign and marketing Journey: require membership of the dedicated newsletter list **and** active consent, exclude unsubscribed or blocklisted contacts, and remove triggers or audiences based on general contact creation or petition-list membership. Confirm that any existing newsletter members have a valid consent record before sending to them. The site does not configure Brevo automations.
2. Confirm that `BREVO_PETITION_LIST_ID` points to list 5 and `BREVO_NEWSLETTER_LIST_ID` to list 6 in the production Functions scope. Keep the existing `BREVO_API_KEY` server-side. Verify the sender `Stefan – Waldspiel Winti <stefan@waldspielwinti.ch>` and its domain in Brevo.
3. Confirm that the existing production key can write contacts and send transactional email. The existing `node scripts/check-brevo.mjs` command can check list reads, sender status and sandbox acceptance from an authorised server-side shell with those variables injected securely. It does not exercise contact writes or prove live delivery. Leave the inactive Brevo automation off; confirmation is sent directly through the transactional API.
4. Confirm the privacy wording, retention and how withdrawal requests will be handled. After approving the production release, set `PETITION_LIVE_ENABLED=true` in the production Functions scope and deploy. The live endpoint also requires a published production deploy, both list IDs and the Brevo key.

Petition submissions and jobs are saved together. Every signer gets one confirmation job; the note about future updates is selected from the stored newsletter consent. An additional newsletter job requires separate recorded consent and waits until the petition membership was accepted. List updates only add membership; they do not remove other memberships or reset unsubscribe flags. The migration adds missing petition membership jobs for existing signatures without modifying consent or resending confirmations. Scheduled delivery retries transient errors with a stable Brevo idempotency key. Review `needs_review` rows in `petition_brevo_jobs` against Brevo's transactional logs or list membership before retrying manually; an accepted response does not guarantee delivery. The donation form remains a browser-only demo.

### Invite-only production pilot

The pilot is closed by default. Keep `PETITION_LIVE_ENABLED` unset. Do not configure or deploy the pilot for a real test until the production test has been approved. No additional login service, database migration or route is required.

1. **Clear the Brevo safety check.** Choose two different addresses or aliases you control that are not already Brevo contacts. Before any pilot deployment with shipping enabled, review active and pending automations and scheduled campaigns for both addresses, including contact creation, updates, list entry (lists 5 and 6), and transactional events. Exclude both test addresses or pause the affected flows before any contact is created. The pilot creates both contacts blocklisted for email campaigns and refuses to update an existing contact. The campaign blocklist is an additional safeguard, not a substitute for checking automation triggers or transactional actions. If these actions cannot be ruled out, do not open the pilot.
2. **Configure one temporary server secret.** After approval, set `PETITION_PILOT_CONFIG` only in the production Functions scope and make an approved production deploy near the start of the test. The JSON object requires `expiresAt` (UTC ISO 8601 ending in `Z`, at most 30 minutes ahead when used), `marketingReviewed` (set to `true` only after step 1), and `testers` (exactly two objects with `email` and `code`). Generate a different cryptographically random 32-byte code for each tester (64 lowercase hex characters); generate and share the codes privately using a password manager or secure local tool. Do not put the secret, codes or addresses in the repo, links or logs. Keep the existing Brevo secret and list settings. Production reads the secret from its deployment; an unset, malformed or expired configuration leaves the pilot closed.
3. **Submit and verify.** Each tester opens `/petition.html#petition-pilot` on the production site, enters their own approved address and personal code, then submits once. One tester leaves the newsletter checkbox unchecked; the other checks it. Confirm one genuine message from Stefan in each inbox, list 5 for both addresses, list 6 only with opt-in, one separate consent record with wording and timestamp, no marketing events for either address, and an unchanged public count. The fragment displays the field; it grants no access. Codes are sent only in the HTTPS POST body. An invalid code or mismatched address cannot write a signature or call Brevo.
4. **Close and reconcile.** The pilot stops initiating calls at expiry; to close early, roll back to the previous production deploy or remove the pilot secret and deploy again. Remove the secret after the test. Pilot jobs are never picked up by the public queue; after a timeout or unclear response, check Brevo and the pilot job status before any manual action rather than requesting a resend. The pilot cannot recall a call already sent to Brevo. Keep the test addresses excluded from marketing, and check their list memberships before re-enabling any paused flows. Do not remove or overwrite existing consent or contacts during cleanup.

## Checking changes

Compare all four pages at desktop, tablet and phone widths. Include the open mobile menu, donation amounts, petition confirmation and expanded FAQ items. For screenshot comparisons, freeze animation and video at the same point on both versions.

The refactor preserves the existing design and includes the newer Stefan Ott portrait copy from GitHub. That approved copy update is the intentional difference from the live site at the time of the refactor.

## Temporary pause (21 December 2026)

Petition, post-signature survey and standalone newsletter signup are paused, not deleted.
All original HTML, API modules, schema, migrations and existing data are retained.
Public links redirect to home via netlify.toml. Registration APIs return HTTP 410
before accessing the database or Brevo. The petition scheduled task is disabled.
Donation wall (/api/wall) and unsubscribe API remain active.

For reactivation remove the redirects and API guard, restore the delivery schedule,
review consent settings and explicitly enable the production live flags.
Keep the database while the donation wall is in use.
