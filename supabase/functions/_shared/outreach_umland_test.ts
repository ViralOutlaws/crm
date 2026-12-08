import { assertEquals } from "jsr:@std/assert";
import { extractEmails, htmlToText } from "./outreach.ts";
import { SEARCH_AREAS, activeAreas, plzInRegions } from "./outreach_search.ts";

Deno.test("Hex-Entities und (at) werden zu E-Mail-Adressen", () => {
  const hex = htmlToText("<p>E-Mail: i&#x6E;f&#x6F;&#x40;praxis&#x2D;test&#x2E;de</p>");
  assertEquals(extractEmails(hex), ["info@praxis-test.de"]);
  assertEquals(extractEmails("E-Mail: jan.konrad (at) aktivpunkt-kempten.de"), ["jan.konrad@aktivpunkt-kempten.de"]);
  assertEquals(extractEmails("info@ remove-this. stb-leutkirch.de"), ["info@stb-leutkirch.de"]);
});

Deno.test("Umland Ulm/Neu-Ulm/Biberach: Gebiete und PLZ", () => {
  const ids = SEARCH_AREAS.map((a) => a.id);
  assertEquals(ids.filter((id) => id === "ulm").length, 1);
  const umland = SEARCH_AREAS.filter((a) => a.region === "umland").map((a) => a.id).sort();
  assertEquals(umland, ["biberach", "illertissen", "laupheim", "neu-ulm", "senden-iller", "ulm", "weissenhorn"]);
  const active = activeAreas(SEARCH_AREAS, ["allgaeu", "umland"]);
  assertEquals(active.some((a) => a.id === "ulm"), true);
  assertEquals(active.some((a) => a.region === "th" || a.id.startsWith("berlin")), false);
  assertEquals(plzInRegions("89073", ["allgaeu", "umland"]), true);
  assertEquals(plzInRegions("89231", ["allgaeu", "umland"]), true);
  assertEquals(plzInRegions("88400", ["allgaeu", "umland"]), true);
  assertEquals(plzInRegions("89073", ["allgaeu"]), false);
  assertEquals(plzInRegions("10115", ["allgaeu", "umland"]), false);
  assertEquals(plzInRegions("87435", ["allgaeu", "umland"]), true);
});
