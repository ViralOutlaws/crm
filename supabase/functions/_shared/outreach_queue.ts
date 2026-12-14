// Warteschlange für Outreach-Erstmails, die der Grok-Bot schreibt (keine externe KI im CRM).
// Der Nachtlauf recherchiert nur. Der Bot holt die Kandidaten über bot-api, schreibt den Text
// und reicht ihn ein. Jede Einreichung läuft durch dieselbe Prüfung wie früher der KI-Entwurf.
// Gespeichert wird nur mit Status "entwurf". Hier wird nie etwas freigegeben oder verschickt.
import { loadGuard, type Guard } from "./outreach_db.ts";
import {
  anlassSatz,
  draftUserPrompt,
  emailFitsSite,
  finalizeMail,
  mailGreeting,
  MIN_OBSERVATIONS,
  outreachSkip,
  rankObservations,
  reviewMail,
  SUBSTANCE_LABEL,
  websiteDomain,
  type EmailArt,
  type MailContext,
  type Observation,
  type PortfolioRef,
} from "./outreach.ts";

type Db = { from: (table: string) => any };

/** Kandidaten älter als das bleiben liegen (Website kann sich geändert haben). */
export const QUEUE_MAX_AGE_DAYS = 30;
export const QUEUE_LIMIT_MAX = 25;
export const QUEUE_SCAN = 100;

export type QueuePerson = { id: string; target_id: string; person?: string | null; rolle?: string | null; email?: string | null; email_art?: string | null };
export type QueueTarget = {
  id: string;
  firma?: string | null;
  web?: string | null;
  domain?: string | null;
  status?: string | null;
  skip_reason?: string | null;
  observations?: unknown;
  branche?: string | null;
  query?: string | null;
  str?: string | null;
  ort?: string | null;
  plz?: string | null;
  osm_id?: string | null;
  impressum_url?: string | null;
  page_excerpt?: string | null;
  created_at?: string | null;
};

export type DraftEnv = {
  guard: Guard;
  wissen: { section: string; content: string }[];
  references: PortfolioRef[];
  places: string[];
};

export type Candidate = {
  target: QueueTarget;
  person: QueuePerson;
  ctx: MailContext & { person: string; rolle: string; firma: string; web: string };
};

const RANK: Record<string, number> = { veroeffentlicht: 0, generisch: 1, vermutet: 2 };

/** Erklärung je Prüfgrund, damit der Bot beim zweiten Versuch weiß, was zu ändern ist. */
export const ISSUE_HINTS: Record<string, string> = {
  [SUBSTANCE_LABEL]: "Mindestens eine Beobachtung aus der Liste als Kunden-Szene aufgreifen (Wörter wie Anfrage, Telefon, Termin, Handy, warten) und sagen, was es kostet.",
  "Ausrufezeichen": "Keine Ausrufezeichen.",
  "Werbesprache": "Keine Werbewörter (innovativ, maßgeschneidert, garantiert, einmalig, nicht zögern ...).",
  "Fachsprache": "Keine Fachwörter (viewport, defer, async, h1, meta description, srcset).",
  "Anleitung": "Keine Handlungsanweisungen an den Betrieb (Stellen Sie, Setzen Sie, Legen Sie ...). Nur das Problem zeigen.",
  "Anrede": "Erste Zeile genau wie in 'greeting' vorgegeben.",
  "Länge": "Fließtext ohne Anrede, Gruß und P.S. muss 95 bis 145 Wörter haben (Ziel 110 bis 140).",
  "Sie": "Durchgehend siezen, kein du/dein/euch.",
  "Anlass": "Den Anlass-Satz aus 'anlass' wörtlich übernehmen (enthält 'Recherche'). Nicht 'zufällig'.",
  "Brücke": "Den Satz 'Genau solche Stellen sind mein Job.' wörtlich einbauen.",
  "Vorstellung": "Vorstellung mit 'Kim Lukas Tobler' und 'Viral Outlaws'.",
  "Terminfrage": "Direkte Terminfrage mit '15 Minuten', 'vor Ort' und einem Fragezeichen nach 'Termin'.",
  "Ausweichoption oder Entwurf": "Kein 'Entwurf', keine Alternative wie 'schicke ich Ihnen'.",
  "Abmeldung fehlt": "Opt-out wörtlich: 'Falls das kein Thema für Sie ist, genügt eine kurze Antwort, dann melde ich mich nicht mehr.'",
  "No-Go": "Keine Preise, kein Euro, keine Förderung, kein Digitalbonus, nie Möbel/Schreiner/Tischler, nie Kims Nebenjob.",
  "Absender fehlt": "Gruß 'Viele Grüße' und in der nächsten Zeile 'Kim'.",
  "Kompliment nicht belegt": "Das Kompliment muss wörtlich im Seitentext stehen und in 'beleg' exakt kopiert sein. Sonst Kompliment weglassen und 'beleg' leer lassen.",
  "Referenz nicht belegt": "Keine Kundennamen außer der erlaubten Referenz.",
  "Gruß": "Nach dem Opt-out genau 'Viele Grüße' und in der nächsten Zeile 'Kim'. Danach höchstens das P.S.",
  "Signatur": "Keine Signatur, Adresse oder Impressum-Zeile und keine Zeile '-- '. Die Geschäftssignatur hängt das CRM beim Versand an.",
  "Betreff": "Betreff 5 bis 120 Zeichen, greift die konkrete Beobachtung auf, kein Werbe-Betreff.",
};

export function issueHints(issues: string[]): { issue: string; hint: string }[] {
  const seen = new Set<string>();
  const out: { issue: string; hint: string }[] = [];
  for (const issue of issues) {
    if (seen.has(issue)) continue;
    seen.add(issue);
    out.push({ issue, hint: ISSUE_HINTS[issue] || "Nur den Ort aus dem Impressum nennen, keine andere Stadt, keinen Stadtteil und keine fremde PLZ." });
  }
  return out;
}

/** Zusätzliche Prüfungen für Bot-Texte: Betreff, Gruß, keine eigene Signatur. */
export function extraIssues(subject: string, body: string): string[] {
  const issues: string[] = [];
  const s = String(subject || "").trim();
  if (s.length < 5 || s.length > 120) issues.push("Betreff");
  if (/!/.test(s) || /innovativ|maßgeschneidert|garantiert|unschlagbar|angebot|rabatt|gratis|kostenlos/i.test(s)) issues.push("Betreff");
  const text = String(body || "");
  if (/^-- ?$/m.test(text) || /impressum\s*:/i.test(text) || /viraloutlaws\.de\/impressum/i.test(text)) issues.push("Signatur");
  if (!/Viele Grüße\s*\n\s*Kim\s*(\n|$)/.test(text)) issues.push("Gruß");
  return issues;
}

export function pickPerson(people: QueuePerson[], target: QueueTarget, guard: Guard): QueuePerson | null {
  const list = people
    .filter((p) => String(p.target_id) === String(target.id))
    .filter((p) => String(p.email_art || "generisch") !== "vermutet")
    .sort((a, b) => (RANK[String(a.email_art)] ?? 9) - (RANK[String(b.email_art)] ?? 9));
  for (const person of list) {
    if (candidateSkip(person, target, guard)) continue;
    return person;
  }
  return null;
}

/** Dieselben Sperren wie früher vor dem KI-Aufruf. null = darf entworfen werden. */
export function candidateSkip(person: QueuePerson, target: QueueTarget, guard: Guard): string | null {
  if (target.status !== "recherchiert" || target.skip_reason) return "Ziel ist nicht recherchiert";
  const email = String(person.email || "").toLowerCase();
  if (!email.includes("@")) return "Keine Adresse";
  if (String(person.email_art || "") === "vermutet") return "Vermutete Adresse";
  const skip = outreachSkip({
    email,
    domain: String(target.domain || ""),
    blocklist: guard.blocklist,
    crm: guard.crm,
    priorEmails: guard.priorEmails,
    priorDomains: guard.priorDomains.filter((d) => websiteDomain(d) !== websiteDomain(String(target.domain || ""))),
    rejectedEmails: guard.rejectedEmails,
    blockedDomains: guard.blockedDomains,
    contacted: guard.contacted,
    firma: target.firma,
    osm: target.osm_id,
  });
  if (skip) return skip;
  if (!emailFitsSite(email, String(target.domain || target.web || ""))) return "Mail-Domain passt nicht zur Website";
  const obs = Array.isArray(target.observations) ? target.observations as Observation[] : [];
  if (rankObservations(obs).length < MIN_OBSERVATIONS) return SUBSTANCE_LABEL;
  return null;
}

export function candidateContext(target: QueueTarget, person: QueuePerson, env: Pick<DraftEnv, "references" | "places">): Candidate["ctx"] {
  return {
    person: String(person.person || ""),
    rolle: String(person.rolle || ""),
    firma: String(target.firma || ""),
    web: String(target.web || ""),
    domain: target.domain || null,
    branche: target.branche || null,
    query: target.query || null,
    ort: target.ort || null,
    plz: target.plz || null,
    places: env.places,
    pageText: target.page_excerpt || null,
    observations: (Array.isArray(target.observations) ? target.observations : []) as Observation[],
    references: env.references,
  };
}

/** Was der Bot pro Kandidat bekommt: Fakten, Pflichtsätze und das vollständige Briefing. */
export function publicCandidate(c: Candidate, env: Pick<DraftEnv, "wissen">) {
  const ranked = rankObservations(c.ctx.observations);
  return {
    target_id: c.target.id,
    person_id: c.person.id,
    firma: c.ctx.firma,
    web: c.ctx.web,
    domain: c.ctx.domain,
    branche: c.ctx.branche,
    impressum: { str: c.target.str || null, plz: c.ctx.plz, ort: c.ctx.ort, url: c.target.impressum_url || null },
    person: c.ctx.person || null,
    rolle: c.ctx.rolle || null,
    email: String(c.person.email || "").toLowerCase(),
    email_art: String(c.person.email_art || "generisch"),
    greeting: mailGreeting(c.ctx.person, c.ctx.rolle),
    anlass: anlassSatz(c.ctx),
    observations: ranked.map((o) => ({ kind: o.kind, befund: o.text, wirkung: o.impact, quelle: o.source })),
    page_text: String(c.ctx.pageText || "").replace(/\s+/g, " ").trim().slice(0, 1500),
    researched_at: c.target.created_at || null,
    brief: draftUserPrompt({ ...c.ctx, wissen: env.wissen, references: c.ctx.references || [] }),
  };
}

/** Prüft einen eingereichten Text. Gibt die Gründe zurück, wenn er durchfällt. */
export function checkSubmission(ctx: Candidate["ctx"], input: { subject: string; body: string; beleg?: string }):
  { ok: true; subject: string; body: string; observations: Observation[] } | { ok: false; issues: string[] } {
  const subject = String(input.subject || "").replace(/\r/g, "").trim().slice(0, 180);
  const body = String(input.body || "").replace(/\r\n?/g, "\n").trim().slice(0, 4000);
  const beleg = String(input.beleg || "").trim().slice(0, 300);
  if (!subject || !body) return { ok: false, issues: ["Betreff oder Text fehlt"] };
  const used = rankObservations(ctx.observations || []);
  const issues = [
    ...reviewMail(body, { observations: used, references: ctx.references || [], anlass: anlassSatz(ctx), beleg, pageText: ctx.pageText, ort: ctx.ort, plz: ctx.plz, places: ctx.places }),
    ...extraIssues(subject, body),
  ];
  if (issues.length) return { ok: false, issues: [...new Set(issues)] };
  const final = finalizeMail({ ...ctx, attempts: [{ subject, body, beleg }] });
  if (!final.ok || final.source !== "ki") return { ok: false, issues: [SUBSTANCE_LABEL] };
  return { ok: true, subject, body, observations: final.observations };
}

export async function loadDraftEnv(sb: Db, workspaceId: string): Promise<DraftEnv> {
  const [guard, wissen, refs, areas] = await Promise.all([
    loadGuard(sb, workspaceId),
    sb.from("wissensbasis").select("section, content").eq("workspace_id", workspaceId),
    sb.from("contacts").select("firma, branche, ort, web, notes, status, archiviert").eq("workspace_id", workspaceId).eq("status", "gewonnen").limit(8),
    sb.from("outreach_areas").select("name").limit(500),
  ]);
  const references: PortfolioRef[] = (refs.data || []).filter((c: { archiviert?: boolean }) => !c.archiviert).map((c: { firma?: string; branche?: string; ort?: string; web?: string; notes?: string }) => ({
    firma: String(c.firma || ""),
    branche: c.branche || "",
    ort: c.ort || "",
    web: c.web || "",
    note: /@|\d{5,}|iban|€/i.test(String(c.notes || "")) ? "" : String(c.notes || "").replace(/\s+/g, " ").trim().slice(0, 160),
  }));
  return {
    guard,
    wissen: (wissen.data || []) as { section: string; content: string }[],
    references,
    places: (areas.data || []).map((a: { name?: string }) => String(a.name || "")).filter(Boolean),
  };
}

const TARGET_COLS = "id, firma, web, domain, status, skip_reason, observations, branche, query, str, ort, plz, osm_id, impressum_url, page_excerpt, created_at";

async function pagedIds(query: () => any, col: string): Promise<string[]> {
  const out: string[] = [];
  const page = 1000;
  for (let from = 0; from < 20000; from += page) {
    const { data, error } = await query().range(from, from + page - 1);
    if (error) throw new Error("Warteschlange nicht lesbar");
    for (const row of data || []) if (row?.[col]) out.push(String(row[col]));
    if (!data || data.length < page) break;
  }
  return out;
}

/** Recherchierte Ziele ohne Entwurf, älteste zuerst, mit der besten erlaubten Adresse. */
export async function listCandidates(sb: Db, workspaceId: string, env: DraftEnv, limit: number, now = Date.now()): Promise<Candidate[]> {
  const since = new Date(now - QUEUE_MAX_AGE_DAYS * 86400000).toISOString();
  const [targetIds, draftedIds] = await Promise.all([
    pagedIds(() => sb.from("outreach_targets").select("id")
      .eq("workspace_id", workspaceId).eq("status", "recherchiert").is("skip_reason", null)
      .gte("created_at", since).order("created_at", { ascending: true }), "id"),
    pagedIds(() => sb.from("outreach_drafts").select("target_id").eq("workspace_id", workspaceId).not("target_id", "is", null).order("id"), "target_id"),
  ]);
  const done = new Set(draftedIds);
  const open = targetIds.filter((id) => !done.has(id)).slice(0, QUEUE_SCAN);
  if (!open.length) return [];
  const [targets, people] = await Promise.all([
    sb.from("outreach_targets").select(TARGET_COLS).eq("workspace_id", workspaceId).in("id", open),
    sb.from("outreach_people").select("id, target_id, person, rolle, email, email_art").eq("workspace_id", workspaceId).in("target_id", open),
  ]);
  if (targets.error || people.error) throw new Error("Warteschlange nicht lesbar");
  const rows = ((targets.data || []) as QueueTarget[]).sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
  const out: Candidate[] = [];
  for (const target of rows) {
    const person = pickPerson((people.data || []) as QueuePerson[], target, env.guard);
    if (!person) continue;
    out.push({ target, person, ctx: candidateContext(target, person, env) });
    if (out.length >= limit) break;
  }
  return out;
}

export async function loadCandidate(sb: Db, workspaceId: string, env: DraftEnv, targetId: string, personId?: string): Promise<{ ok: true; candidate: Candidate } | { ok: false; error: string }> {
  const target = await sb.from("outreach_targets").select(TARGET_COLS).eq("workspace_id", workspaceId).eq("id", targetId).maybeSingle();
  if (target.error) throw new Error("Ziel nicht lesbar");
  if (!target.data) return { ok: false, error: "Kandidat nicht gefunden." };
  const existing = await sb.from("outreach_drafts").select("id").eq("workspace_id", workspaceId).eq("target_id", targetId).limit(1);
  if (existing.data?.[0]) return { ok: false, error: "Für diesen Kandidaten gibt es schon einen Entwurf." };
  const people = await sb.from("outreach_people").select("id, target_id, person, rolle, email, email_art").eq("workspace_id", workspaceId).eq("target_id", targetId);
  if (people.error) throw new Error("Personen nicht lesbar");
  const list = (people.data || []) as QueuePerson[];
  const row = target.data as QueueTarget;
  let person: QueuePerson | null = null;
  if (personId) {
    person = list.find((p) => String(p.id) === personId) || null;
    if (!person) return { ok: false, error: "Person gehört nicht zu diesem Kandidaten." };
    const skip = candidateSkip(person, row, env.guard);
    if (skip) return { ok: false, error: `Nicht mehr entwerfbar: ${skip}` };
  } else {
    person = pickPerson(list, row, env.guard);
    if (!person) return { ok: false, error: "Nicht mehr entwerfbar." };
  }
  return { ok: true, candidate: { target: row, person, ctx: candidateContext(row, person, env) } };
}

export async function insertDraft(sb: Db, workspaceId: string, c: Candidate, mail: { subject: string; body: string; observations: Observation[] }) {
  const art = String(c.person.email_art || "generisch") as EmailArt;
  const inserted = await sb.from("outreach_drafts").insert({
    workspace_id: workspaceId,
    target_id: c.target.id,
    person_id: c.person.id,
    subject: mail.subject,
    body: mail.body,
    observations: mail.observations,
    status: "entwurf",
    email: String(c.person.email || "").toLowerCase(),
    email_art: art,
    guess_ok: false,
    unread: false,
    updated_at: new Date().toISOString(),
  }).select("id, status").single();
  if (inserted.error || !inserted.data) throw new Error("Entwurf nicht gespeichert");
  return inserted.data as { id: string; status: string };
}

/** Bot gibt auf: eingebaute Vorlage versuchen, sonst als "zu wenig Substanz" ablegen. */
export async function giveUpCandidate(sb: Db, workspaceId: string, c: Candidate, useTemplate: boolean) {
  if (useTemplate) {
    const mail = finalizeMail({ ...c.ctx, attempts: [] });
    if (mail.ok) {
      const row = await insertDraft(sb, workspaceId, c, mail);
      return { ok: true, result: "vorlage", draft_id: row.id, status: row.status };
    }
  }
  await sb.from("outreach_targets").update({ status: "duenn", skip_reason: SUBSTANCE_LABEL, updated_at: new Date().toISOString() })
    .eq("id", c.target.id).eq("workspace_id", workspaceId);
  return { ok: true, result: "duenn" };
}

/** Anzahl Kandidaten, die auf einen Bot-Entwurf warten. */
export async function countCandidates(sb: Db, workspaceId: string): Promise<number> {
  const env = await loadDraftEnv(sb, workspaceId);
  return (await listCandidates(sb, workspaceId, env, QUEUE_SCAN)).length;
}
