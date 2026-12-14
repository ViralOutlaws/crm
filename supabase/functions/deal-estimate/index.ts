// Schätzt einen Deal-Wert ohne externe KI: Paketpreis aus der Wissensbasis. Prüft das Nutzer-JWT selbst.
import { cors, json, userClient } from "../_shared/edge_auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "Nur POST" }, 405);
  try {
    const { sb } = await userClient(req);
    const body = await req.json().catch(() => ({}));
    const contactId = String(body.contactId || "");
    const contact = await sb.from("contacts").select("id, firma, person, notes, ana, status, quelle").eq("id", contactId).maybeSingle();
    if (contact.error || !contact.data) return json({ error: "Kontakt fehlt" }, 404);
    const pakete = await sb.from("pakete").select("name, preis, beschreibung").limit(40);
    const first = Array.isArray(pakete.data) ? pakete.data[0] as { name?: string; preis?: number } : null;
    const wert = Number(first?.preis) || 0;
    const paket = first?.name || "";
    const grund = wert ? "Paketpreis aus der Wissensbasis, ohne KI." : "Kein Paketpreis gefunden, bitte Wert setzen.";
    await sb.from("contacts").update({
      ki_wert: wert || null,
      ki_paket: paket || null,
      ki_grund: grund,
      ki_override: false,
    }).eq("id", contactId);
    return json({ wert, paket, grund });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Fehler" }, 401);
  }
});
