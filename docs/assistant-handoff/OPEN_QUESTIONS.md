# Offene Fragen

Stand 2026-12-19. Nummern E-x entsprechen `docs/plattform-architektur.md`, Abschnitt 12.

## Kritisch
| Frage | Hinweis |
|---|---|
| E-1 Modell: `gpt-live-1.1` festschreiben oder `gpt-live-1.2` prüfen? | EU-Datenresidenz-Tabelle listet nur `1`/`1.1`; Empfehlung `1.1` |
| E-2 Delegationsmodus `client` oder `responses`? | Empfehlung `client` (Datenpfad, Kosten, Kontrolle) |
| E-3 Telefonieweg Direkt-SIP bestätigen? | setzt SIP-Trunk mit TLS + Pflicht-SRTP beim Anbieter voraus – erst im Testbetrieb belegbar |
| E-10 Absicherung des öffentlichen SIP-Eingangs | SIP-Header (`To`) sind „untrusted“; offen, ob OpenAI/Anbieter Absender-Authentisierung bieten |
| E-9 Rechtsprüfung (DSGVO/AVV, UWG/TKG, Art. 50 KI-VO, Aufzeichnung) | keine Rechtsberatung vorhanden; vor Telefonie-Testbetrieb |
| E-5 Hosting-Anbieter (EU) und Zeitpunkt | nur Anforderungen dokumentiert, keine Kosten ermittelt |
| Echter Smoke-Test (E-7): Termin, EU-Projekt, Kostendeckel | ohne Freigabe kein API-Aufruf |

## Wichtig
| Frage | Hinweis |
|---|---|
| E-4 Anbieter-Shortlist (Telnyx/Twilio/optional Bandwidth) | Telnyx: deutsche Nummernanforderungen und ausgehende DE-Preise nicht gefunden; Twilio: SIP-Preise nicht erhoben; sipgate: Doku-Hosts gesperrt, unverifiziert |
| Ob der EU-WebSocket-Host für Live `eu.api.openai.com` ist | in der Doku nicht ausdrücklich bestätigt |
| Signaturverfahren der OpenAI-Webhooks | vor Umsetzung gegen Testvektoren prüfen |
| Konkrete Parallel-Limits des OpenAI-Kontos | nur im Konto sichtbar |
| Umfang „30 Tage Abuse-Logs“ und „Zero Data Retention mit Einschränkungen“ für Live | vertraglich/AVV klären |
| E-6 Aufbewahrungsfristen (Vorschlag 90 Tage Rohdaten) | Entscheidung offen |
| E-8 Audio-Produktion: Kostenrahmen (Vorschlag ≤ 10 $), Review-Verantwortlicher, Kennzeichnungstext | nach Smoke-Test |
| E-11 Rufumleitungsart der Kunden (sofort/bei Nichtannahme/besetzt) und Onboarding-Text | Anrufer-Rufnummer kann bei Weiterleitung fehlen |
| PostgreSQL-Aussagen (RLS, Pooling) | nicht gegen PG-Doku geprüft, per Tests zu belegen |
| Wie gelangen Wizard-Daten zum Server (Empfangsendpunkt, Auth)? | Phase 3 |
| Verfügbarkeit von `ffmpeg` lokal/CI | nur im Cloud-Container bestätigt |

## Später relevant
| Frage | Hinweis |
|---|---|
| Betreiber-/Admin-Konsole, Rollen, Abrechnung | nicht begonnen |
| Integrationen (E-Mail, Kalender, CRM, WhatsApp) real anbinden | nur Konzept |
| Mehrsprachigkeit, `gpt-live-1`-Abschaltung 2027-06-01 (frühere Prüfung, Sekundärquelle) | Beispiele mancher Anbieter nennen noch `gpt-live-1` |
| Screenreader-/axe-/Lighthouse-Prüfung, Tests auf echten Geräten | offen |
| Weitere Bildmotive für Wizard und Website | offen |
