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

## SaaS-Plattform (Teil B, Entscheidungsliste D-1 bis D-15)
Siehe `docs/plattform-architektur.md`, Abschnitt 32.1. Kritisch vor Phase A: D-1 Portal-Frontend (Spike), D-2 Identity (Eigenbau/IdP), D-6 Domainstruktur, D-8 Hosting/Objektspeicher, D-13 API-Stil, D-14 Mehrere Assistenten je Mandant, D-15 MFA-Pflicht. Vor Phase D: D-3 Testphase, D-4 Zahlungsanbieter, D-9 Preismodell, Rechtsprüfung (DSGVO/AVV, Berufsgeheimnis, Art. 50 KI-VO, UWG/TDDDG, Steuer/E-Rechnung). Vor Phase G: D-7 App-Technologie.

## Offen nach dem 48-Stunden-Auftrag (Stand 2026-12-20)
Freigaben/Entscheidungen, die nur der Inhaber treffen kann (Details und Rechtsliste: `docs/arbeitsplan-48h.md`, `docs/rechtliche-pruefpunkte.md`):
| Thema | Frage |
|-------|-------|
| Firmendaten | Impressum-Angaben (`site.config.mjs` `company.*`) sind leer; ohne sie darf die Website nicht veröffentlicht werden (Release-Check scheitert absichtlich). |
| Rechtsprüfung | Impressum, Datenschutzerklärung, AGB, AVV, Aufzeichnung/KI-Hinweis, Cookie/Tracking sind ungeprüfte Entwürfe. |
| Zahlungsanbieter | Auswahl, Vertrag, Webhook-Anbindung; bis dahin nur Vormerkung der Tarifwahl. |
| E-Mail-Dienst | Auswahl, Domain-Authentifizierung (SPF/DKIM/DMARC), AVV; bis dahin kein Versand. |
| Hosting/DNS | EU-Anbieter, Domains/Subdomains, TLS, Backups, Monitoring. |
| IdP | OIDC-Anbieter ja/nein (Ersatz für das eigene `identity`-Modul). |
| Preise | Preise in `site.config.mjs` sind Konfiguration des Inhabers und noch nicht bestätigt. |
| Telefonanbieter | Rufnummern, Weiterleitung und Testanruf-Anbindung für Kunden (aktuell manuell/Simulation). |
