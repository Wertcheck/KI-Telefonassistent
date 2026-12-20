# Betreiberwechsel: Einzelunternehmen → UG

Stand: 2026-12-20. **Keine Rechtsberatung.** Alle Punkte sind Prüfpunkte für Rechtsanwalt und Steuerberater.

## Prinzip
Alle Angaben zum Anbieter stehen ausschließlich in `site.config.mjs` unter `operator`. Impressum, Datenschutz, AGB, AVV, KI-Hinweise, Kontaktseite, Footer und die abgeleitete Sicht `company` lesen nur diesen Block. Rechtsformabhängiges (Inhaber:in oder Geschäftsführer:in, Registerzeile nur bei UG, Haftungssatz) steckt als Struktur in `ROLES` in `src/components/legal.mjs`, nicht in kopierten Texten.

## Welche Felder wechseln
| Feld | Einzelunternehmen | UG |
|---|---|---|
| `operator.rechtsform` | `'einzelunternehmen'` | `'ug'` |
| `operator.name` | Name der Inhaberin/des Inhabers (ggf. Handelsname) | Firma inkl. „(haftungsbeschränkt)“ |
| `operator.vertretung` | Inhaber:in | Geschäftsführer:in |
| `operator.anschrift`, `standort` | Anschrift Inhaber/Betrieb | Sitz der Gesellschaft |
| `operator.register` | entfällt | Registergericht + HRB-Nummer (Pflicht, Release-Check) |
| `operator.ustIdNr` | falls vorhanden | neue USt-IdNr. der UG |
| `operator.email`, `telefon` | prüfen, ob Adressen/Nummern bleiben | prüfen |
| `operator.aufsicht`, `verantwortlichMStV`, `datenschutzKontakt` | prüfen | prüfen |
| `operator.gueltigAb` | Datum des Wechsels | Datum des Wechsels |
| `operator.textVersion` | erhöhen (z. B. `1.1`) | erhöhen |
| `operator.rechtstexteFreigegeben` | auf `false` zurücksetzen, bis neue Fassung geprüft ist | dann erneut `true` |

## Verträge der Bestandskunden (Prüfpunkte)
- Vertragsübernahme: Wechsel des Vertragspartners durch Rechtsformänderung bzw. Neugründung. Klären, ob Übertragung (Vertragsübernahme mit Zustimmung/Information der Kunden) oder Neuabschluss erforderlich ist. AGB-Klausel zur Rechtsnachfolge ist im Gerüst als Platzhalter vorgesehen (AGB Abschnitt 12).
- AGB und AVV: neuer Vertragspartner/Auftragsverarbeiter; Neuzuordnung der AVV (Art. 28 DSGVO) auf die UG, Unterauftragnehmerverträge ebenfalls.
- Information der Kunden: Mitteilung mit Datum, neuen Anbieterdaten, Bankverbindung, USt-IdNr.
- Rechnungsdaten: Rechnungssteller, Anschrift, Steuernummer/USt-IdNr., Bankverbindung; Rechnungsvorlagen und Zahlungsanbieter-Konto umstellen. Steuerberater fragen (Übergang offener Forderungen, laufende Abos).
- Datenschutz: Verantwortlicher in Datenschutzerklärung wechselt; Verarbeitungsverzeichnis, Auftragsverarbeiter-Verträge (Telefonie, KI, Hosting, E-Mail), ggf. Information betroffener Personen (Art. 13/14).
- Domains, Telefonnummern, Anbieterkonten (Telefonie, KI, E-Mail, Zahlung): Inhaberwechsel bzw. neue Verträge.
- Versionierung: Texte tragen `textVersion` und `gueltigAb`. Alte Fassungen archivieren (Nachweis, welche Fassung wann galt). Einwilligungsversionen im Backend (z. B. `consentVersion`, `CONSENT_VERSION`) bei inhaltlicher Änderung erhöhen.

## Checkliste
1. Betreiberangaben und Verträge mit Anwalt/Steuerberater abstimmen.
2. `operator` aktualisieren, `textVersion` erhöhen, `gueltigAb` setzen, `rechtstexteFreigegeben` auf `false`.
3. Rechtstexte prüfen lassen, Platzhalter ersetzen, Freigabe auf `true`.
4. `node scripts/build.mjs` und `node scripts/release-check.mjs` (muss ohne Blocker laufen).
5. Bestandskunden informieren bzw. Vertragsübernahme abwickeln.
6. Backend/Portal: Betreiberdaten in E-Mail-Fußzeilen und Rechnungsvorlagen angleichen (nicht Teil dieses Website-Blocks).
