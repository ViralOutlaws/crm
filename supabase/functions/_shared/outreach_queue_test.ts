import { assertEquals } from "jsr:@std/assert";
import { composePeerMail, emptyContacted, type Observation } from "./outreach.ts";
import { candidateContext, candidateSkip, checkSubmission, extraIssues, issueHints, pickPerson, publicCandidate, type QueueTarget } from "./outreach_queue.ts";
import type { Guard } from "./outreach_db.ts";

const OBS: Observation[] = [
  { kind: "mobil", text: "Auf dem Handy ist die Schrift winzig.", source: "https://musterwerk.example.test/", tip: "Seite für kleine Bildschirme anpassen.", impact: "Wer am Handy sucht, muss zoomen und springt ab.", wert: "Mehr Anfragen vom Handy." },
  { kind: "kontakt", text: "Kein Formular, nur eine Telefonnummer.", source: "https://musterwerk.example.test/kontakt", tip: "Formular ergänzen.", impact: "Wer abends anfragen will, findet nur ein Telefon.", wert: "Anfragen auch nach Feierabend." },
  { kind: "aktualitaet", text: "Stand 2019 im Impressum.", source: "https://musterwerk.example.test/impressum", tip: "Aktualisieren.", impact: "Die Seite wirkt nicht gepflegt.", wert: "Vertrauen." },
];

const TARGET: QueueTarget = {
  id: "11111111-1111-4111-8111-111111111111",
  firma: "Musterwerk GmbH",
  web: "https://musterwerk.example.test/",
  domain: "musterwerk.example.test",
  status: "recherchiert",
  skip_reason: null,
  observations: OBS,
  branche: "Maschinenbau und Industrie",
  query: "Maschinenbau und Industrie · Ulm",
  ort: "Ulm",
  plz: "89073",
  page_excerpt: "Wir bauen Sondermaschinen für die Verpackungsindustrie.",
};

const GUARD: Guard = { crm: [], blocklist: [], priorEmails: [], priorDomains: ["musterwerk.example.test"], rejectedEmails: [], blockedDomains: [], contacted: emptyContacted() };
const PERSON = { id: "22222222-2222-4222-8222-222222222222", target_id: TARGET.id, person: "Lena Muster", rolle: "Geschäftsführerin", email: "lena.muster@musterwerk.example.test", email_art: "veroeffentlicht" };
const ENV = { references: [], places: ["Berlin-Mitte", "Kempten"], wissen: [{ section: "Ton", content: "Persönlich, kein Werbeton." }] };

function goodMail() {
  const ctx = candidateContext(TARGET, PERSON, ENV);
  const mail = composePeerMail(ctx);
  if (!mail) throw new Error("keine Mail");
  return { ctx, mail };
}

Deno.test("Queue: gültiger Bot-Text geht durch, Fehler kommen mit Gründen und Hinweisen zurück", () => {
  const { ctx, mail } = goodMail();
  const ok = checkSubmission(ctx, { subject: mail.subject, body: mail.body });
  assertEquals(ok.ok, true);
  const loud = checkSubmission(ctx, { subject: mail.subject, body: mail.body.replace("Passt Ihnen", "Super! Passt Ihnen") });
  assertEquals(!loud.ok && loud.issues.includes("Ausrufezeichen"), true);
  const berlin = checkSubmission(ctx, { subject: mail.subject, body: mail.body.replace("in Ulm", "in Berlin-Mitte") });
  assertEquals(!berlin.ok && berlin.issues.some((i) => i.startsWith("Ort passt nicht")), true);
  if (!berlin.ok) assertEquals(issueHints(berlin.issues).every((h) => h.hint.length > 10), true);
  const signed = checkSubmission(ctx, { subject: mail.subject, body: `${mail.body}\n\n-- \nKim Lukas Tobler\nImpressum: https://www.viraloutlaws.de/impressum` });
  assertEquals(!signed.ok && signed.issues.includes("Signatur"), true);
  const praise = checkSubmission(ctx, { subject: mail.subject, body: mail.body.replace("gestoßen.", "gestoßen. Ihre Arbeit ist weltweit führend."), beleg: "weltweit führend" });
  assertEquals(!praise.ok && praise.issues.includes("Kompliment nicht belegt"), true);
  const empty = checkSubmission(ctx, { subject: "", body: mail.body });
  assertEquals(empty.ok, false);
});

Deno.test("Queue: Betreff, Gruß und Signatur", () => {
  assertEquals(extraIssues("Gratis Angebot!", "Viele Grüße\nKim"), ["Betreff"]);
  assertEquals(extraIssues("Anfragen nach Feierabend auf musterwerk.de", "Text\n\nViele Grüße\nKim\n\nP.S. Noch etwas."), []);
  assertEquals(extraIssues("Anfragen nach Feierabend", "Text\n\nGruß Kim"), ["Gruß"]);
});

Deno.test("Queue: Sperren wie im Nachtlauf, vermutete Adressen nie", () => {
  assertEquals(candidateSkip(PERSON, TARGET, GUARD), null);
  assertEquals(candidateSkip({ ...PERSON, email_art: "vermutet" }, TARGET, GUARD), "Vermutete Adresse");
  assertEquals(candidateSkip({ ...PERSON, email: "info@andere-firma.de" }, TARGET, GUARD), "Mail-Domain passt nicht zur Website");
  assertEquals(candidateSkip(PERSON, TARGET, { ...GUARD, blocklist: [PERSON.email] }), "Abgemeldet");
  assertEquals(candidateSkip(PERSON, { ...TARGET, status: "duenn" }, GUARD), "Ziel ist nicht recherchiert");
  assertEquals(candidateSkip(PERSON, { ...TARGET, observations: OBS.slice(0, 1) }, GUARD), "zu wenig Substanz");
  const generic = { ...PERSON, id: "33333333-3333-4333-8333-333333333333", person: "", email: "info@musterwerk.example.test", email_art: "generisch" };
  const guessed = { ...PERSON, id: "44444444-4444-4444-8444-444444444444", email_art: "vermutet" };
  assertEquals(pickPerson([guessed, generic, PERSON], TARGET, GUARD)?.id, PERSON.id);
  assertEquals(pickPerson([guessed], TARGET, GUARD), null);
});

Deno.test("Queue: Kandidat enthält Fakten und Briefing, aber keine Secrets", () => {
  const { ctx } = goodMail();
  const pub = publicCandidate({ target: TARGET, person: PERSON, ctx }, ENV);
  assertEquals(pub.greeting, "Guten Tag Frau Muster,");
  assertEquals(pub.impressum.ort, "Ulm");
  assertEquals(pub.anlass.includes("Recherche"), true);
  assertEquals(pub.observations.length >= 2, true);
  assertEquals(pub.brief.includes("Antworte nur als JSON"), true);
  assertEquals(JSON.stringify(pub).includes("service_role"), false);
});
