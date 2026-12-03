import { checkBrevo } from "../netlify/petition/brevo-check.mjs";

for (const outcome of await checkBrevo(process.env)) console.log(outcome);
console.log("Der Test bestätigt weder die Zustellung einer echten E-Mail noch Schreibrechte für Kontakte.");
