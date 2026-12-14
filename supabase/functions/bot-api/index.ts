// bot-api: Auth über den Bot-Token (SHA-256 in bot_tokens), nicht über das Nutzer-JWT.
// Die Service-Role bleibt in dieser Funktion. Sie wird nie gelesen oder zurückgegeben.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  type BotId,
  allowedOrigin,
  RATE_WINDOW_MS,
  checkGlobalLimit,
  checkIpLimit,
  clientIpForLimit,
  noteInvalidAttempt,
  noteValidToken,
  retryAfterSeconds,
  appendBotResult,
  authorizeRunUpdate,
  bearerToken,
  corsHeaders,
  isRunStatus,
  matchToken,
  normLinks,
  planMirror,
  publicError,
  pushEvent,
  sha256Hex,
  BOT_META,
} from "../_shared/bot_leitstand.ts";
import {
  berlinDay,
  CONTACT_BODY_LIMIT,
  contactBatchSummary,
  contactInputs,
  contactLookup,
  contactResult,
  EMPTY_PLZ_FILTER,
  likePattern,
  orIlike,
  planContactBatch,
  prepareContact,
  requestTooLarge,
  withWorkspaceLock,
  type ContactKey,
} from "../_shared/bot_contacts.ts";
import {
  ilikeExact,
  matchOpenLead,
  normTel,
  planCall,
  planDoNotCall,
  planList,
  terminTitel,
  wiedervorlageText,
  type LeadFields,
} from "../_shared/bot_calls.ts";
import {
  checkSubmission,
  giveUpCandidate,
  insertDraft,
  issueHints,
  listCandidates,
  loadCandidate,
  loadDraftEnv,
  publicCandidate,
  QUEUE_LIMIT_MAX,
  QUEUE_SCAN,
} from "../_shared/outreach_queue.ts";

/** Nur diese Bots dürfen Outreach-Erstmails holen und einreichen. */
const OUTREACH_BOTS = new Set<string>(["developy"]);

const rates = { valid: new Map<string, number[]>(), invalid: new Map<string, number[]>() };

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const headers = corsHeaders(origin, "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (origin && !allowedOrigin(origin)) return json({ error: "Origin nicht erlaubt." }, 403, headers);
  if (req.method !== "GET" && req.method !== "POST") return json({ error: "Nur GET oder POST." }, 405, headers);

  const now = Date.now();
  const ip = clientIpForLimit(req.headers);
  const token = bearerToken(req.headers.get("authorization"));
  let hash = "";
  if (token) {
    try {
      hash = await sha256Hex(token);
    } catch {
      hash = "";
    }
  }

  const ipGate = checkIpLimit(rates, ip, now);
  if (!ipGate.ok) return tooMany(headers, ipGate.retryAfter);
  if (!token || !hash) {
    noteInvalidAttempt(rates, ip, now);
    return json({ error: "Token ungültig." }, 401, headers);
  }

  const globalGate = checkGlobalLimit(rates, hash, now);
  if (!globalGate.ok) return tooMany(headers, globalGate.retryAfter);

  let admin: SupabaseClient;
  try {
    admin = serviceClient();
  } catch (e) {
    return json({ error: publicError(e) }, 500, headers);
  }

  const tokenRes = await admin.from("bot_tokens").select("bot, workspace_id, token_hash, revoked_at").eq("token_hash", hash).maybeSingle();
  if (tokenRes.error) return json({ error: "Token nicht prüfbar." }, 500, headers);
  const matched = matchToken(hash, tokenRes.data ? [tokenRes.data] : []);
  if (!matched.ok) {
    noteInvalidAttempt(rates, ip, now);
    return json({ error: "Token ungültig." }, 401, headers);
  }
  if (!noteValidToken(rates, hash, now)) {
    return tooMany(headers, retryAfterSeconds(now, RATE_WINDOW_MS, rates.valid.get(hash) || []));
  }
  const scope = { bot: matched.bot, workspace_id: matched.workspace_id };

  try {
    if (req.method === "GET") {
      const url = new URL(req.url);
      if (url.searchParams.get("op") === "outreach_queue") {
        return json(await outreachQueue(admin, scope, { limit: url.searchParams.get("limit") }), 200, headers);
      }
      const runId = url.searchParams.get("run_id");
      if (runId) return json(await getRun(admin, scope, runId), 200, headers);
      return json(await listRuns(admin, scope), 200, headers);
    }

    let raw = "";
    try {
      raw = await req.text();
    } catch {
      return json({ error: "Anfrage leer." }, 400, headers);
    }
    if (raw.length > CONTACT_BODY_LIMIT) return json({ error: "Anfrage zu groß." }, 413, headers);
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("json");
      body = parsed as Record<string, unknown>;
    } catch {
      return json({ error: "Ungültiges JSON." }, 400, headers);
    }
    const op = String(body.op || "update");
    if (requestTooLarge(raw.length, op)) return json({ error: "Anfrage zu groß." }, 413, headers);
    if (op === "list") return json(await listRuns(admin, scope), 200, headers);
    if (op === "get") return json(await getRun(admin, scope, String(body.run_id || "")), 200, headers);
    if (op === "update") return json(await updateRun(admin, scope, body), 200, headers);
    if (op === "mirror") return json(await mirrorRun(admin, scope, String(body.run_id || "")), 200, headers);
    if (op === "create_contacts" || op === "create_contact") return json(await createContacts(admin, scope, body, op), 200, headers);
    if (op === "log_call") return json(await logCall(admin, scope, body), 200, headers);
    if (op === "list_calls") return json(await listCalls(admin, scope, body), 200, headers);
    if (op === "set_do_not_call") return json(await setDoNotCall(admin, scope, body), 200, headers);
    if (op === "outreach_queue") return json(await outreachQueue(admin, scope, body), 200, headers);
    if (op === "outreach_submit") {
      const res = await outreachSubmit(admin, scope, body);
      return json(res, res.ok ? 200 : 422, headers);
    }
    if (op === "outreach_give_up") return json(await outreachGiveUp(admin, scope, body), 200, headers);
    return json({ error: "Unbekannte Operation." }, 400, headers);
  } catch (e) {
    const msg = publicError(e);
    const status = /nicht gefunden/i.test(msg) ? 404 : /nicht erlaubt|erst bei Status|gehört einem anderen/i.test(msg) ? 409 : 400;
    return json({ error: msg }, status, headers);
  }
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = "id, workspace_id, bot, aufgabe_id, title, instructions, status, result, links, created_at, updated_at, events";

function assertId(id: string): string {
  if (!UUID.test(id)) throw new Error("Lauf nicht gefunden.");
  return id;
}

async function listRuns(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }) {
  const { data, error } = await admin.from("bot_runs").select(COLS)
    .eq("bot", scope.bot)
    .eq("workspace_id", scope.workspace_id)
    .order("created_at", { ascending: false })
    .limit(25);
  if (error) throw new Error("Läufe nicht lesbar.");
  return { ok: true, bot: scope.bot, runs: (data || []).map(publicRun) };
}

async function getRun(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, runId: string) {
  const id = assertId(runId);
  const row = await loadOwn(admin, scope, id);
  return { ok: true, run: publicRun(row) };
}

async function loadOwn(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, id: string) {
  const { data, error } = await admin.from("bot_runs").select(COLS)
    .eq("id", id)
    .eq("bot", scope.bot)
    .eq("workspace_id", scope.workspace_id)
    .maybeSingle();
  if (error) throw new Error("Lauf nicht lesbar.");
  if (!data) throw new Error("Lauf nicht gefunden.");
  return data;
}

async function updateRun(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, body: Record<string, unknown>) {
  const id = assertId(String(body.run_id || ""));
  const row = await loadOwn(admin, scope, id);
  const next = body.status == null || body.status === "" ? null : String(body.status);
  const gate = authorizeRunUpdate(scope, { bot: String(row.bot), workspace_id: String(row.workspace_id), status: String(row.status) }, next);
  if (!gate.ok) throw new Error(gate.error);
  if (next && !isRunStatus(next)) throw new Error("Status unbekannt.");
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (next) patch.status = next;
  if (body.result !== undefined) {
    if (body.result !== null && typeof body.result !== "string") throw new Error("Ergebnis muss Text sein.");
    patch.result = body.result == null ? null : String(body.result).slice(0, 8000);
  }
  if (body.links !== undefined) patch.links = normLinks(body.links);
  const note = body.event == null ? "" : String(body.event).replace(/[<>\u0000]/g, "").trim().slice(0, 500);
  if (note || next) {
    patch.events = pushEvent(row.events, {
      at: new Date().toISOString(),
      status: next || String(row.status),
      message: note || `Status ${next}.`,
    });
  }
  if (Object.keys(patch).length === 1) throw new Error("Nichts zu ändern.");
  const { error } = await admin.from("bot_runs").update(patch)
    .eq("id", id)
    .eq("bot", scope.bot)
    .eq("workspace_id", scope.workspace_id);
  if (error) throw new Error("Lauf nicht aktualisiert.");
  const fresh = await loadOwn(admin, scope, id);
  return { ok: true, run: publicRun(fresh) };
}

async function mirrorRun(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, runId: string) {
  const id = assertId(runId);
  const row = await loadOwn(admin, scope, id);
  const gate = planMirror(scope, {
    bot: String(row.bot),
    workspace_id: String(row.workspace_id),
    status: String(row.status),
    aufgabe_id: row.aufgabe_id ? String(row.aufgabe_id) : null,
  });
  if (!gate.ok) throw new Error(gate.error);
  const aufgabeId = String(row.aufgabe_id);
  const task = await admin.from("aufgaben").select("id, beschreibung, workspace_id").eq("id", aufgabeId).eq("workspace_id", scope.workspace_id).maybeSingle();
  if (task.error || !task.data) throw new Error("Aufgabe nicht gefunden.");
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const links = normLinks(row.links);
  const beschreibung = appendBotResult(task.data.beschreibung ? String(task.data.beschreibung) : null, scope.bot, String(row.result || ""), links, day);
  const upd = await admin.from("aufgaben").update({
    status: "done",
    beschreibung,
    updated_at: new Date().toISOString(),
  }).eq("id", aufgabeId).eq("workspace_id", scope.workspace_id);
  if (upd.error) throw new Error("Aufgabe nicht aktualisiert.");
  const events = pushEvent(row.events, { at: new Date().toISOString(), status: "erledigt", message: "An Aufgabe gespiegelt." });
  await admin.from("bot_runs").update({ events, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("bot", scope.bot)
    .eq("workspace_id", scope.workspace_id);
  return { ok: true, aufgabe_id: aufgabeId, status: "done" };
}

function toContactKey(row: { id?: unknown; firma?: unknown; plz?: unknown; email?: unknown; web?: unknown }): ContactKey {
  return {
    id: String(row.id),
    firma: row.firma == null ? null : String(row.firma),
    plz: row.plz == null ? null : String(row.plz),
    email: row.email == null ? null : String(row.email),
    web: row.web == null ? null : String(row.web),
  };
}

async function collectContactKeys(
  admin: SupabaseClient,
  workspaceId: string,
  filter: (query: any) => any,
): Promise<ContactKey[]> {
  const out: ContactKey[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const query = admin.from("contacts").select("id, firma, plz, email, web").eq("workspace_id", workspaceId).order("id", { ascending: true });
    const { data, error } = await filter(query).range(from, from + page - 1);
    if (error) throw new Error("Kontakte nicht prüfbar.");
    for (const row of data || []) out.push(toContactKey(row));
    if (!data || data.length < page) return out;
  }
}

async function loadMatchingContacts(
  admin: SupabaseClient,
  workspaceId: string,
  items: unknown[],
  botName: string,
  day: string,
): Promise<ContactKey[]> {
  const candidates: Array<{ firma: string; plz: string | null; email: string | null; web: string | null }> = [];
  for (const item of items) {
    const prepared = prepareContact(item, botName, day);
    if (prepared.ok) candidates.push(prepared.row);
  }
  const lookup = contactLookup(candidates);
  const found = new Map<string, ContactKey>();
  const add = (rows: ContactKey[]) => {
    for (const row of rows) found.set(row.id, row);
  };
  if (lookup.emails.length) {
    add(await collectContactKeys(admin, workspaceId, (query) => query.or(orIlike("email", lookup.emails.map(likePattern)))));
  }
  if (lookup.domains.length) {
    add(await collectContactKeys(admin, workspaceId, (query) => query.or(orIlike("web", lookup.domains.map((domain) => `%${likePattern(domain)}%`)))));
  }
  if (lookup.plz.length) {
    add(await collectContactKeys(admin, workspaceId, (query) => query.in("plz", lookup.plz)));
  }
  if (lookup.emptyPlz) {
    add(await collectContactKeys(admin, workspaceId, (query) => query.or(EMPTY_PLZ_FILTER)));
  }
  return [...found.values()];
}

async function createContacts(
  admin: SupabaseClient,
  scope: { bot: BotId; workspace_id: string },
  body: Record<string, unknown>,
  op: string,
) {
  const parsed = contactInputs(op, body);
  if (!parsed.ok) throw new Error(parsed.error);
  return await withWorkspaceLock(scope.workspace_id, () => writeContacts(admin, scope, body, parsed.items));
}

async function writeContacts(
  admin: SupabaseClient,
  scope: { bot: BotId; workspace_id: string },
  body: Record<string, unknown>,
  items: unknown[],
) {
  const day = berlinDay();
  const botName = BOT_META[scope.bot].name;
  const index = await loadMatchingContacts(admin, scope.workspace_id, items, botName, day);
  const results: Record<string, unknown>[] = [];
  for (const item of items) {
    const plan = planContactBatch([item], index, botName, () => crypto.randomUUID(), day)[0];
    if (plan.kind !== "insert") {
      results.push(contactResult(plan));
      continue;
    }
    const { error } = await admin.from("contacts").insert({
      ...plan.row,
      id: plan.id,
      workspace_id: scope.workspace_id,
      archiviert: false,
      notizen: [],
      dokumente: [],
      checks: [],
      updated_at: new Date().toISOString(),
    });
    if (error) {
      results.push({ error: "Kontakt nicht angelegt." });
      continue;
    }
    index.push({
      id: plan.id,
      firma: plan.row.firma,
      plz: plan.row.plz,
      email: plan.row.email,
      web: plan.row.web,
    });
    results.push({ created: true, id: plan.id });
  }
  await noteContactBatch(admin, scope, body.run_id, results);
  return { ok: true, results };
}

async function noteContactBatch(
  admin: SupabaseClient,
  scope: { bot: BotId; workspace_id: string },
  runIdRaw: unknown,
  results: Record<string, unknown>[],
) {
  const runId = typeof runIdRaw === "string" ? runIdRaw : "";
  if (!UUID.test(runId)) return;
  try {
    const row = await loadOwn(admin, scope, runId);
    const events = pushEvent(row.events, {
      at: new Date().toISOString(),
      status: String(row.status),
      message: contactBatchSummary(results),
    });
    await admin.from("bot_runs").update({ events, updated_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("bot", scope.bot)
      .eq("workspace_id", scope.workspace_id);
  } catch { /* Nachweis am Lauf ist optional und blockiert das Anlegen nicht. */ }
}

const LEAD_COLS = "id, firma, person, tel, email, note, do_not_call, sperre_seit, converted_contact_id, created_at, updated_at";
const CALL_COLS = "id, contact_id, lead_id, created_at, result, objection, note, next_step, next_date, befund, slot1, slot2, zeit, wiedervorlage_id, kal_event_id";

function publicCall(row: Record<string, unknown>) {
  return {
    id: row.id,
    contact_id: row.contact_id ?? null,
    lead_id: row.lead_id ?? null,
    created_at: row.created_at,
    result: row.result,
    objection: row.objection ?? null,
    note: row.note ?? null,
    next_step: row.next_step ?? null,
    next_date: row.next_date ?? null,
    befund: row.befund ?? null,
    slot1: row.slot1 ?? null,
    slot2: row.slot2 ?? null,
    zeit: row.zeit ?? null,
    wiedervorlage_id: row.wiedervorlage_id ?? null,
    kal_event_id: row.kal_event_id ?? null,
  };
}

function publicLead(row: Record<string, unknown>) {
  return {
    id: row.id,
    firma: row.firma,
    person: row.person ?? null,
    tel: row.tel ?? null,
    email: row.email ?? null,
    note: row.note ?? null,
    do_not_call: row.do_not_call === true,
    sperre_seit: row.sperre_seit ?? null,
    converted_contact_id: row.converted_contact_id ?? null,
    created_at: row.created_at,
  };
}

async function findOpenLead(admin: SupabaseClient, workspaceId: string, lead: LeadFields) {
  const found = new Map<string, { id: string; firma: string | null; person: string | null; tel: string | null; converted_contact_id: string | null }>();
  const add = (rows: Record<string, unknown>[] | null) => {
    for (const row of rows || []) {
      found.set(String(row.id), {
        id: String(row.id),
        firma: row.firma == null ? null : String(row.firma),
        person: row.person == null ? null : String(row.person),
        tel: row.tel == null ? null : String(row.tel),
        converted_contact_id: row.converted_contact_id == null ? null : String(row.converted_contact_id),
      });
    }
  };
  const base = () => admin.from("call_leads").select(LEAD_COLS).eq("workspace_id", workspaceId).is("converted_contact_id", null);
  const byName = await base().ilike("firma", ilikeExact(lead.firma)).limit(20);
  if (byName.error) throw new Error("Leads nicht lesbar.");
  add(byName.data);
  const tail = normTel(lead.tel || "").slice(-8);
  if (tail.length >= 8) {
    const byTel = await base().ilike("tel", `%${tail}%`).limit(20);
    if (byTel.error) throw new Error("Leads nicht lesbar.");
    add(byTel.data);
  }
  const id = matchOpenLead(lead, [...found.values()]);
  if (!id) return null;
  return found.get(id) || null;
}

async function logCall(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, body: Record<string, unknown>) {
  const plan = planCall(body);
  if (!plan.ok) throw new Error(plan.error);
  const now = new Date().toISOString();
  let contact: { id: string; firma: string; person: string | null; status: string; doNotCall: boolean } | null = null;
  let leadId = plan.leadId;
  let lead: Record<string, unknown> | null = null;

  if (plan.contactId) {
    const res = await admin.from("contacts").select("id, firma, person, status, do_not_call").eq("id", plan.contactId).eq("workspace_id", scope.workspace_id).maybeSingle();
    if (res.error) throw new Error("Kontakt nicht lesbar.");
    if (!res.data) throw new Error("Kontakt nicht gefunden.");
    contact = { id: String(res.data.id), firma: String(res.data.firma || "Betrieb"), person: res.data.person == null ? null : String(res.data.person), status: String(res.data.status || ""), doNotCall: res.data.do_not_call === true };
  } else if (plan.leadId) {
    const res = await admin.from("call_leads").select(LEAD_COLS).eq("id", plan.leadId).eq("workspace_id", scope.workspace_id).maybeSingle();
    if (res.error) throw new Error("Lead nicht lesbar.");
    if (!res.data) throw new Error("Lead nicht gefunden.");
    if (res.data.converted_contact_id) throw new Error("Lead ist schon ein Kontakt.");
    lead = res.data;
    leadId = String(res.data.id);
  } else if (plan.newLead) {
    const existing = await findOpenLead(admin, scope.workspace_id, plan.newLead);
    if (existing) {
      leadId = existing.id;
      const res = await admin.from("call_leads").select(LEAD_COLS).eq("id", existing.id).eq("workspace_id", scope.workspace_id).maybeSingle();
      if (res.error || !res.data) throw new Error("Lead nicht lesbar.");
      lead = res.data;
    } else {
      const id = crypto.randomUUID();
      const row = {
        id,
        workspace_id: scope.workspace_id,
        firma: plan.newLead.firma,
        person: plan.newLead.person,
        tel: plan.newLead.tel,
        email: plan.newLead.email,
        note: plan.newLead.note,
        do_not_call: false,
        sperre_seit: null,
        created_at: now,
        updated_at: now,
      };
      const ins = await admin.from("call_leads").insert(row);
      if (ins.error) throw new Error("Lead nicht angelegt.");
      lead = row;
      leadId = id;
    }
  }

  const firma = contact?.firma || (lead?.firma == null ? "Betrieb" : String(lead.firma));
  const person = contact?.person || (lead?.person == null ? null : String(lead.person));
  const callId = crypto.randomUUID();
  const callRow: Record<string, unknown> = {
    id: callId,
    workspace_id: scope.workspace_id,
    contact_id: contact?.id || null,
    lead_id: contact ? null : leadId,
    created_at: now,
    result: plan.call.result,
    objection: plan.call.objection,
    note: plan.call.note,
    next_step: plan.call.nextStep,
    next_date: plan.call.nextDate,
    befund: plan.call.befund,
    slot1: plan.call.slot1,
    slot2: plan.call.slot2,
    zeit: plan.call.zeit,
  };
  const inserted = await admin.from("anrufe").insert(callRow);
  if (inserted.error) throw new Error("Anruf nicht gespeichert.");

  let wiedervorlageId: string | null = null;
  if (plan.wiedervorlage) {
    wiedervorlageId = crypto.randomUUID();
    const wv = await admin.from("wiedervorlagen").insert({
      id: wiedervorlageId,
      workspace_id: scope.workspace_id,
      kontakt_id: contact?.id || null,
      text: wiedervorlageText(firma, person),
      datum: plan.wiedervorlage.datum,
      done: false,
    });
    if (wv.error) throw new Error("Wiedervorlage nicht angelegt.");
  }
  let kalEventId: string | null = null;
  if (plan.termin) {
    kalEventId = crypto.randomUUID();
    const ev = await admin.from("kal_events").insert({
      id: kalEventId,
      workspace_id: scope.workspace_id,
      titel: terminTitel(firma),
      datum: plan.termin.datum,
      zeit: plan.termin.zeit,
      typ: "termin",
      kontakt_id: contact?.id || null,
      notiz: plan.termin.notiz,
    });
    if (ev.error) throw new Error("Termin nicht angelegt.");
  }
  if (wiedervorlageId || kalEventId) {
    await admin.from("anrufe").update({ wiedervorlage_id: wiedervorlageId, kal_event_id: kalEventId })
      .eq("id", callId)
      .eq("workspace_id", scope.workspace_id);
    callRow.wiedervorlage_id = wiedervorlageId;
    callRow.kal_event_id = kalEventId;
  }

  let doNotCall = contact ? contact.doNotCall : lead?.do_not_call === true;
  if (plan.sperre) {
    doNotCall = true;
    if (lead) {
      lead.do_not_call = true;
      lead.sperre_seit = now;
    }
    const patch = { do_not_call: true, sperre_seit: now, updated_at: now };
    if (contact) {
      const upd = await admin.from("contacts").update(patch).eq("id", contact.id).eq("workspace_id", scope.workspace_id);
      if (upd.error) throw new Error("Sperre nicht gesetzt.");
    } else if (leadId) {
      const upd = await admin.from("call_leads").update(patch).eq("id", leadId).eq("workspace_id", scope.workspace_id);
      if (upd.error) throw new Error("Sperre nicht gesetzt.");
    }
  } else if (contact && plan.termin) {
    const patch: Record<string, unknown> = {
      naechster_schritt: plan.termin.datum,
      naechster_schritt_text: "Entwurf zeigen",
      updated_at: now,
    };
    if (contact.status === "lead") patch.status = "erstgespraech";
    await admin.from("contacts").update(patch).eq("id", contact.id).eq("workspace_id", scope.workspace_id);
  } else if (contact && plan.wiedervorlage) {
    await admin.from("contacts").update({
      naechster_schritt: plan.wiedervorlage.datum,
      naechster_schritt_text: "Rückruf",
      updated_at: now,
    }).eq("id", contact.id).eq("workspace_id", scope.workspace_id);
  }

  const countQuery = admin.from("anrufe").select("id", { count: "exact", head: true }).eq("workspace_id", scope.workspace_id);
  const counted = contact
    ? await countQuery.eq("contact_id", contact.id)
    : await countQuery.eq("lead_id", leadId);
  return {
    ok: true,
    call: publicCall(callRow),
    lead: !contact && lead ? publicLead(lead) : null,
    do_not_call: doNotCall,
    wiedervorlage_id: wiedervorlageId,
    kal_event_id: kalEventId,
    attempt: counted.count,
  };
}

async function listCalls(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, body: Record<string, unknown>) {
  const plan = planList(body);
  if (!plan.ok) throw new Error(plan.error);
  let query = admin.from("anrufe").select(CALL_COLS).eq("workspace_id", scope.workspace_id).order("created_at", { ascending: false }).limit(plan.limit);
  if (plan.contactId) query = query.eq("contact_id", plan.contactId);
  if (plan.leadId) query = query.eq("lead_id", plan.leadId);
  const { data, error } = await query;
  if (error) throw new Error("Anrufe nicht lesbar.");
  let leads: Record<string, unknown>[] = [];
  if (plan.openLeads) {
    const listed = await admin.from("call_leads").select(LEAD_COLS).eq("workspace_id", scope.workspace_id).is("converted_contact_id", null).order("created_at", { ascending: false }).limit(plan.limit);
    if (listed.error) throw new Error("Leads nicht lesbar.");
    leads = listed.data || [];
  }
  return { ok: true, calls: (data || []).map(publicCall), leads: leads.map(publicLead) };
}

async function setDoNotCall(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, body: Record<string, unknown>) {
  const plan = planDoNotCall(body);
  if (!plan.ok) throw new Error(plan.error);
  const now = new Date().toISOString();
  const patch = { do_not_call: plan.on, sperre_seit: plan.on ? now : null, updated_at: now };
  if (plan.contactId) {
    const row = await admin.from("contacts").select("id").eq("id", plan.contactId).eq("workspace_id", scope.workspace_id).maybeSingle();
    if (row.error) throw new Error("Kontakt nicht lesbar.");
    if (!row.data) throw new Error("Kontakt nicht gefunden.");
    const upd = await admin.from("contacts").update(patch).eq("id", plan.contactId).eq("workspace_id", scope.workspace_id);
    if (upd.error) throw new Error("Sperre nicht gesetzt.");
    return { ok: true, contact_id: plan.contactId, do_not_call: plan.on, sperre_seit: patch.sperre_seit };
  }
  if (!plan.leadId) throw new Error("Lead nicht gefunden.");
  const row = await admin.from("call_leads").select("id, converted_contact_id").eq("id", plan.leadId).eq("workspace_id", scope.workspace_id).maybeSingle();
  if (row.error) throw new Error("Lead nicht lesbar.");
  if (!row.data) throw new Error("Lead nicht gefunden.");
  const upd = await admin.from("call_leads").update(patch).eq("id", plan.leadId).eq("workspace_id", scope.workspace_id);
  if (upd.error) throw new Error("Sperre nicht gesetzt.");
  return { ok: true, lead_id: plan.leadId, do_not_call: plan.on, sperre_seit: patch.sperre_seit };
}

function assertOutreachBot(scope: { bot: BotId; workspace_id: string }) {
  if (!OUTREACH_BOTS.has(String(scope.bot))) throw new Error("Outreach ist für diesen Bot nicht erlaubt.");
}

function assertTarget(id: unknown): string {
  const value = String(id || "");
  if (!UUID.test(value)) throw new Error("Kandidat nicht gefunden.");
  return value;
}

async function outreachQueue(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, body: Record<string, unknown>) {
  assertOutreachBot(scope);
  const limit = Math.max(1, Math.min(QUEUE_LIMIT_MAX, Number(body.limit) || 10));
  const env = await loadDraftEnv(admin, scope.workspace_id);
  const all = await listCandidates(admin, scope.workspace_id, env, QUEUE_SCAN);
  return {
    ok: true,
    total: all.length,
    candidates: all.slice(0, limit).map((c) => publicCandidate(c, env)),
    answer_format: { subject: "string", body: "string", beleg: "string (wörtliche Stelle aus page_text oder leer)" },
  };
}

async function outreachSubmit(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, body: Record<string, unknown>) {
  assertOutreachBot(scope);
  const targetId = assertTarget(body.target_id);
  const personId = body.person_id == null || body.person_id === "" ? undefined : String(body.person_id);
  if (personId && !UUID.test(personId)) throw new Error("Person gehört nicht zu diesem Kandidaten.");
  for (const key of ["subject", "body", "beleg"]) {
    if (body[key] != null && typeof body[key] !== "string") throw new Error(`${key} muss Text sein.`);
  }
  const env = await loadDraftEnv(admin, scope.workspace_id);
  const found = await loadCandidate(admin, scope.workspace_id, env, targetId, personId);
  if (!found.ok) return { ok: false, target_id: targetId, issues: [found.error], hints: [] };
  const checked = checkSubmission(found.candidate.ctx, {
    subject: String(body.subject || ""),
    body: String(body.body || ""),
    beleg: body.beleg == null ? "" : String(body.beleg),
  });
  if (!checked.ok) return { ok: false, target_id: targetId, issues: checked.issues, hints: issueHints(checked.issues) };
  if (body.dry_run === true) return { ok: true, dry_run: true, target_id: targetId, stored: false };
  const row = await insertDraft(admin, scope.workspace_id, found.candidate, checked);
  return { ok: true, target_id: targetId, draft_id: row.id, status: row.status, stored: true };
}

async function outreachGiveUp(admin: SupabaseClient, scope: { bot: BotId; workspace_id: string }, body: Record<string, unknown>) {
  assertOutreachBot(scope);
  const targetId = assertTarget(body.target_id);
  const env = await loadDraftEnv(admin, scope.workspace_id);
  const found = await loadCandidate(admin, scope.workspace_id, env, targetId);
  if (!found.ok) throw new Error(found.error.includes("nicht gefunden") ? "Kandidat nicht gefunden." : found.error);
  const res = await giveUpCandidate(admin, scope.workspace_id, found.candidate, body.template !== false);
  return { ...res, target_id: targetId };
}

function publicRun(row: Record<string, unknown>) {
  return {
    id: row.id,
    bot: row.bot,
    aufgabe_id: row.aufgabe_id,
    title: row.title,
    instructions: row.instructions,
    status: row.status,
    result: row.result,
    links: row.links,
    created_at: row.created_at,
    updated_at: row.updated_at,
    events: row.events,
  };
}

function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Dienst nicht konfiguriert.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function tooMany(headers: Record<string, string>, retryAfter: number) {
  return json({ error: "Zu viele Anfragen. Kurz warten." }, 429, {
    ...headers,
    "Retry-After": String(retryAfter),
    "Access-Control-Expose-Headers": "Retry-After",
  });
}

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}
