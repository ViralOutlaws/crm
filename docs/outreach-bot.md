# Outreach-Erstmails vom Grok-Bot

Seit Dezember 2026 läuft im CRM keine externe KI mehr. Der Nachtlauf (`outreach-night`, 1–7 Uhr) sucht und recherchiert nur. Jedes recherchierte Ziel ohne Entwurf ist ein **Kandidat**. Der Grok-Bot (Developy) holt die Kandidaten morgens über `bot-api`, schreibt Betreff und Text und reicht sie ein. Jede Einreichung läuft durch dieselbe Prüfung wie früher der KI-Entwurf (`reviewMail` und `finalizeMail` in `_shared/outreach.ts`, plus Betreff, Gruß und keine eigene Signatur in `_shared/outreach_queue.ts`). Gespeichert wird nur mit Status `entwurf`. Freigeben und Versand bleiben bei Kim. Nichts wird automatisch freigegeben oder verschickt.

## Zugang

`POST https://jjfmxiqippkgqkwihgek.supabase.co/functions/v1/bot-api`, Header `Authorization: Bearer <Developy-Bot-Token>`, `Content-Type: application/json`. Der Token wird als SHA-256 in `bot_tokens` geprüft. Nur der Bot `developy` darf die Outreach-Operationen nutzen. Bei 429 `Retry-After` abwarten.

## Operationen

`outreach_queue` (auch `GET …/bot-api?op=outreach_queue&limit=10`): `{"op":"outreach_queue","limit":10}` (1–25). Antwort `{ok, total, candidates:[…], answer_format}`. Pro Kandidat: `target_id`, `person_id`, `firma`, `web`, `domain`, `branche`, `impressum {str, plz, ort, url}`, `person`, `rolle`, `email`, `email_art`, `greeting` (Anrede wörtlich), `anlass` (Anlass-Satz wörtlich), `observations [{kind, befund, wirkung, quelle}]` (erste ist der Hebel), `page_text` (nur hieraus darf ein Kompliment stammen), `researched_at`, `brief` (vollständiges Briefing mit Kims Regeln und Wissensbasis).

`outreach_submit`: `{"op":"outreach_submit","target_id":"…","person_id":"…","subject":"…","body":"…","beleg":"…","dry_run":false}`. `beleg` ist die wörtliche Stelle aus `page_text` für das Kompliment, sonst leer. `dry_run: true` prüft nur und speichert nichts. Erfolg: `200 {ok:true, draft_id, status:"entwurf", stored:true}`. Durchgefallen: `422 {ok:false, issues:[…], hints:[{issue, hint}]}`. Dann einmal mit den Hinweisen neu schreiben.

`outreach_give_up`: `{"op":"outreach_give_up","target_id":"…","template":true}`. Nach dem zweiten Fehlversuch. Mit `template: true` (Standard) legt das CRM die eingebaute Vorlage als Entwurf an, wenn sie die Prüfung besteht, sonst wird das Ziel als „zu wenig Substanz“ abgelegt. Antwort `{ok, result:"vorlage"|"duenn"}`.

## Regeln im Text

Der Text endet mit „Viele Grüße“ und in der nächsten Zeile „Kim“, danach optional das P.S. Keine Adresse, kein Impressum, keine Zeile `-- `: die volle Geschäftssignatur (Name, Adresse, Impressum-Link) hängt `outreach-send` beim Versand an.

## Warteschlange

Kandidaten bleiben bis zu 30 Tage in der Schlange. Der Nachtlauf hört auf zu suchen, sobald offene Entwürfe plus wartende Kandidaten das Ziel (`prep_target`, Standard 50) erreichen. Der Knopf „Entwürfe schreiben“ im CRM nutzt nur noch die eingebaute Vorlage.
