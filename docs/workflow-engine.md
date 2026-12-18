# Nachbearbeitung und Workflow-Engine – Konzept

Status: **nur konzipiert**. Im Code gibt es noch keine Workflow-Engine. Die Website zeigt die Funktion als „In Entwicklung“ und nicht als verfügbar.

## Ziel
Nach einem Anruf löst der Assistent konfigurierbare Folgeschritte aus. Der Kunde füllt so wenig wie möglich selbst aus.

Ablauf (Schornsteinfeger als Beispiel):
1. Anruf, Absicht erkennen (z. B. „Feuerstättenschau“, „Störung“).
2. Pflichtfelder im Gespräch erfragen (Name, Adresse, Objekt, Dringlichkeit, Terminwunsch).
3. Fehlende Felder gezielt nachfragen.
4. Rest per **vorausgefülltem Formularlink** (WhatsApp oder E-Mail) bestätigen lassen.
5. Daten an den Betrieb übergeben (E-Mail, später CRM/Branchensoftware).

## Prinzip
Ein gemeinsamer **Workflow-Core**. Branchen liefern nur **Vorlagen** (Daten, kein Code). Alles ist pro Mandant überschreibbar.

## Datenmodell (Erweiterung von Schema v2 → v3, Entwurf)
Wird in dasselbe versionierte Modell aufgenommen (`TelvoModel`), keine zweite Konfigurationslogik.

```
workflows[]: {
  id, name, aktiv,
  absicht: { id, label, erkennungsbeispiele[] },
  felder[]: { id, label, typ: text|telefon|email|adresse|datum|auswahl|datei,
              pflicht: bool, frage: string, sensibel: bool, quelle: gespraech|formular },
  nachfragen: { max: number, wennFehlt: formular|rueckruf|ignorieren },
  formular: { vorlageId, ablaufStunden, vorausfuellen: bool, bestaetigungPflicht: bool },
  aktionen[]: { id, typ: whatsapp|email|dokument|benachrichtigung|integration|rueckruf,
                bedingung: { feld, op, wert }|null, vorlageId, empfaenger: kunde|betrieb|extern,
                freigabe: automatisch|manuell },
  eskalation: { wenn: [...], ziel }
}
vorlagen: { nachrichten[] , formulare[] , dokumente[] }
```

Regeln:
- Branchenvorlagen sind Startwerte (`branche → workflows[]`), vollständig änderbar.
- `sensibel: true` Felder (Gesundheit, Recht) nur bei Bedarf, Formularlink statt Klartext in Chat/Mail, kurze Ablaufzeit.
- Aktionen mit Rechtswirkung (Rechnung, Vertragsdokumente) haben `freigabe: manuell` als Pflicht.
- Änderungen durch Assistenten oder Berater laufen wie bisher über `reviewPatch/applyPatch` mit Bestätigung kritischer Pfade.

## Branchenvorlagen (Startpunkte)
| Branche | Felder |
|---|---|
| Handwerk / Schornsteinfeger | Name, Adresse, Anliegen, Objektinfos, Dringlichkeit, Terminwunsch, Bescheinigungen (Datei) |
| Arztpraxis | Anliegen, Wunschtermin, Rückrufwunsch, organisatorische Angaben (keine Diagnosen im Gespräch) |
| Kanzlei | Anliegen, Rechtsgebiet, Rückrufdaten, Mandatsanfrage, Dokumente nur per sicherem Link |
| Immobilien | Objekt, Standort, Besichtigungswunsch, Interessentendaten |
| Dienstleister | Leistung, Projektumfang, Terminwunsch, Kontakt |

## Backend-Abhängigkeiten
Telefonie-Pipeline mit Gesprächszusammenfassung und Feldextraktion, Job-Queue, Formularservice mit signierten Links, Versand-Adapter, Audit-Log, Mandantentrennung. Nichts davon ist im Frontend umgesetzt.
