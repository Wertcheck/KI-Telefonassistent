# Online-Vorschau mit echtem Backend (Demo, nicht produktiv)

Ziel: Unter **https://wertcheck.github.io/KI-Telefonassistent/** die volle Anwendung bedienen – Website, Einrichtungs-Wizard, Kundenportal (`/portal/`), Telvo Assist – mit **echtem Backend und echter Datenbank**, aber ausschließlich **Sandbox-/Fake-Anbietern**. Es fließt kein Geld, es wird keine Rufnummer bestellt, es gibt keinen KI-Aufruf bei OpenAI, es wird keine E-Mail versendet.

```
GitHub Pages (statisch)                          Render (Frankfurt, Free)
 /KI-Telefonassistent/           ── HTTPS ──►     telvo-preview-api  (Node 22, server/index.mjs, Demo-Profil)
 /KI-Telefonassistent/portal/    (CORS, Bearer)   telvo-preview-db   (PostgreSQL, Rollen telvo_app/provisioner/…)
```

## Was Sie tun müssen (einmalig, ca. 10 Minuten)

1. **Render-Konto** anlegen: https://render.com → Sign up (GitHub-Login ist am einfachsten; es wird **keine Kreditkarte** für die Free-Pläne verlangt – *prüfen, Render kann das ändern*).
2. Im Render-Dashboard: **New → Blueprint** → GitHub-Konto verbinden → Repository `wertcheck/KI-Telefonassistent` wählen (Render braucht Lesezugriff auf das Repository).
3. **Branch** `claude/telvo-website-redesign-ws2pls` wählen (steht auch in `render.yaml`), Blueprint-Namen vergeben, **Apply**. Render legt an: Web-Service `telvo-preview-api` und Datenbank `telvo-preview-db`.
4. Umgebungsvariablen müssen Sie **nicht** eintragen: `render.yaml` setzt alles (Demo-Profil, Sandbox-Treiber, `TELVO_ALLOWED_ORIGINS=https://wertcheck.github.io`); `TELVO_DEMO_MASTER_SECRET` erzeugt Render selbst, daraus werden alle Schlüssel und Datenbankpasswörter abgeleitet. Nur prüfen: Ist Ihr GitHub-Benutzer ein anderer als `wertcheck`, passen Sie `TELVO_ALLOWED_ORIGINS` an (nur Origin, ohne Pfad).
5. Warten, bis der Service **Live** ist (Erststart ca. 3–6 Minuten: Build, Rollen, 15 Migrationen). Im Log erscheinen `[bootstrap] rollen bereit`, `migrationen: 15 neu angewendet`, `server.start`.
6. **API-URL kopieren** (oben im Service, z. B. `https://telvo-preview-api.onrender.com`). Prüfen: `…/healthz` liefert `{"ok":true,…}`, `…/api/v1/meta` enthält `"demo":true`.
7. Nur wenn die URL **nicht** `https://telvo-preview-api.onrender.com` heißt (Render hängt bei vergebenem Namen ein Suffix an): GitHub → Repository → Settings → Secrets and variables → Actions → **Variables** → `PREVIEW_API_URL` = `https://<ihre-url>/api/v1`.
8. Website und Portal veröffentlichen: `gh workflow run preview.yml --ref claude/telvo-website-redesign-ws2pls` (oder GitHub → Actions → „Preview (nicht produktiv)“ → Run workflow). Danach unter dem bisherigen Link erreichbar: Website, **Anmelden** (oben rechts) bzw. `/KI-Telefonassistent/portal/`.

Der Produktions-Workflow `pages.yml` (nur `main`) und telvo.de sind nicht berührt; es gibt keine DNS-Änderung.

## Erster Aufruf: „Backend wird gestartet …“

Der Free-Plan schläft nach **15 Minuten ohne Zugriffe** ein; das Aufwecken dauert **ca. 1 Minute** (Quelle: Render-Doku „Free“). Die Oberflächen überbrücken das:
- **Portal:** gelbe Leiste „Das Demo-Backend wird gestartet …“, Anfragen werden bis zu ca. 1 Minute automatisch wiederholt (nur Netzfehler/Gateway-Fehler, nie echte Fehlerantworten).
- **Widget (Telvo Assist):** Meldung „Das Demo-Backend wird gestartet …“, meldet sich danach von selbst.
- **Wizard:** Bot-Schutz-Abruf und Übergabe warten und wiederholen; Hinweis im Ergebnisfeld.
Tipp: Seite einmal öffnen und eine Minute warten, bevor Sie jemandem etwas zeigen.

## Was in der Demo simuliert ist

| Bereich | Verhalten in der Demo |
|---|---|
| Telvo Assist | `TELVO_ASSIST_PROVIDER=fake`: regelbasiert, kein KI-Modell, **kein** OpenAI-Aufruf; Antworten sind als „Simulation“ gekennzeichnet; Sprachmodus nur simuliert (kein Audio). Kleine Kontingente (öffentlich 30/Tag je Netz, Portal 40/Tag je Nutzer). |
| Zahlung/Tarife | `sandbox`: simulierter Checkout, keine Kartendaten, kein Geld. Tarifwahl ≠ bezahlt. |
| Telefonie/Rufnummern | `sandbox`: Einrichtung läuft bis zum simulierten Test und endet als „Testbetrieb (nicht aktiv)“. Keine Rufnummer, kein Anruf. |
| E-Mail | `outbox`: nichts wird versendet. **Registrierung bestätigt das Konto sofort** (Demo-Hinweis „Es wird keine E-Mail versendet“). **Passwort-Reset und Einladungs-Links per Mail funktionieren nicht** – bei vergessenem Passwort einfach neues Testkonto anlegen. |
| Betreiber | Keine Betreiberfunktionen: kein Dev-Endpunkt, keine Betreiber-Datenbankverbindung. Vertrags-/Aktivierungsschritte des Betreibers (Live-Schaltung) sind nicht auslösbar; das ist gewollt. |
| Bot-/Rate-Schutz | bleibt aktiv (`TELVO_BOTCHECK=basic`, Rate-Limits ×5 wegen gemeinsamer Proxy-Adresse). |

Sichtbar gekennzeichnet: Vorschau-Banner (Website), **Demo-Leiste im Portal**, „Demo – simulierte Anbieter, keine echten Daten eingeben“ im Widget.

## Sicherheit und Datenschutz

- **Nur Testdaten eingeben** (erfundene Namen, `…@example.test`-Adressen). Die Datenbank liegt bei Render in Frankfurt; der Link ist öffentlich, jeder kann Testkonten anlegen.
- **Startschutz `TELVO_ENV=demo`** (`server/config.mjs` `demoGuard`): Der Server startet nicht, wenn irgendein echter Zugang gesetzt ist (`OPENAI_API_KEY`, `SIPGATE_*`, `TELVO_PAYMENT_API_KEY`/Checkout, `TELVO_SMTP_*`, Turnstile …), wenn Treiber `openai`/`checkout`/`sipgate`/`test-live`/`smtp` gewählt sind, wenn Dev-/Betreiberfunktionen an sind oder die CORS-Origin kein konkretes https-Origin ist. Das Profil läuft mit `NODE_ENV=production` (HSTS, Secure-Header, starke Geheimnisse, Origin-Pflicht, Bot-Schutz). In **echter** Produktion bleiben Sandbox/Fake/Mock weiter verboten (Test `server/test/demo.test.mjs`).
- **Aufräumen:** Demo-Mandanten samt Konten werden nach **7 Tagen** (`TELVO_DEMO_RETENTION_DAYS`) über den vorgesehenen Löschpfad (`operator_erase_tenant`, Nachweis im Betreiberprotokoll) entfernt – beim Start und alle 6 Stunden (`render-bootstrap.mjs cleanup`). Mandantenlose Reste unterliegen den normalen Aufbewahrungsfristen (`retention_policies`). Der Free-Plan schläft ein; die Bereinigung läuft dann beim nächsten Start.
- **Demo-Kompromisse (nur Demo!):** (1) Der Provisionierungs-Worker läuft im Webprozess (Free-Plan hat keinen Worker-Dienst), aber mit **eigener** Datenbankrolle `telvo_provisioner` – nicht mit der App-Rolle. (2) Der Render-Datenbankbenutzer und das Master-Geheimnis liegen in der Prozessumgebung, damit der Start Rollen/Migrationen/Aufräumen selbst erledigen kann. Für Produktion: getrennte Dienste, Migration als eigener Deploy-Schritt, Secret-Store (siehe `docs/domains-und-hosting.md`).

## Warum Bearer-Sitzung statt Cookie (Entscheidung)

Portal (`wertcheck.github.io`) und API (`…onrender.com`) liegen auf **verschiedenen Sites** (beide Domains stehen auf der Public-Suffix-Liste). Das Produktions-Cookie `telvo_session` ist `SameSite=Lax` und würde bei diesen Fetch-Anfragen nicht mitgesendet; `SameSite=None; Secure` wäre ein Drittanbieter-Cookie, das Safari und Firefox standardmäßig und Chrome im Inkognito-Modus bzw. künftig blockieren – das Ergebnis wäre je Browser unzuverlässig. Daher nutzt die Demo die vorhandene **Geräte-Sitzung** (`POST /auth/device/login`): kurzlebiges Zugriffs-Token (15 min) + rotierendes Refresh-Token (Wiederverwendungserkennung), im Portal nur in `sessionStorage` des Tabs, als `Authorization: Bearer`-Header. Vorteile: funktioniert in jedem Browser, kein Cookie → kein CSRF-Vektor, strikte CORS-Allowlist bleibt. Nachteil: Token im JS-Speicher (XSS-Risiko; das Portal baut DOM nur über `textContent`, CSP `script-src 'self'`). **Produktion bleibt unverändert** (Cookie `SameSite=Lax`, gleiche registrierbare Domain, Startprüfung). Aktivierung nur über die Build-Konfiguration `TELVO_DEMO=1` (→ `portal/config.js`: `demo`, `bearer`); das Widget auf der Website arbeitet ohne Anmeldung (`credentials: omit`).

## Grenzen und Kosten (Free-Pläne, Stand Render-Doku, bitte aktuell prüfen: https://render.com/docs/free)

- Web-Service: schläft nach 15 min; 750 Instanzstunden/Monat je Workspace; Dateisystem flüchtig (nichts Wichtiges lokal ablegen).
- **Free-Postgres läuft 30 Tage ab** (danach 14 Tage Frist zum Upgrade, dann Löschung), 1 GB, keine Backups, nur **eine** Free-Datenbank je Workspace. Nach Ablauf: Datenbank im Dashboard neu anlegen (Blueprint erneut synchronisieren) – alle Testdaten sind dann weg, das Bootstrap richtet alles neu ein.
- Drosselung/Neustarts durch Render jederzeit möglich; kein SLA.

## Abschalten / Löschen

- Vorübergehend: Render → Service `telvo-preview-api` → **Suspend** (die Website bleibt, Portal/Widget melden dann „Server nicht erreichbar“).
- Endgültig: Render → Blueprint → Delete (Service **und** Datenbank) – alle Demo-Daten sind unwiderruflich weg.

## Technik (Referenz)

| Datei | Zweck |
|---|---|
| `render.yaml` | Blueprint: Web-Service + Postgres, nur Demo-Werte |
| `scripts/render-bootstrap.mjs` | Start: Schlüssel ableiten → Rollen (`telvo_owner/app/operator/provisioner`) idempotent anlegen → migrieren → Demo-Aufräumen → Server starten; `cleanup` allein; nur `node` + `pg` |
| `server/config.mjs` | `TELVO_ENV=demo`, `demoGuard`, Demo-Ausnahmen (Sandbox/Fake/Mock, kein same-site-Zwang) |
| `server/modules/identity.mjs`, `server/api.mjs` | Demo-Registrierung (sofort bestätigt), `/meta` `demo` |
| `portal/js/core.js`, `scripts/build-portal.mjs` | Bearer-Sitzung, Kaltstart-Wiederholung, Demo-Leiste, `config.js` aus `TELVO_API_URL`/`TELVO_DEMO` |
| `.github/workflows/preview.yml` | baut Website + Portal, `PREVIEW_API_URL` |
| `scripts/qa-online-demo.mjs`, `scripts/qa-online-coldstart.mjs` | Browser-QA (Chrome/CDP) im Cross-Site-Zuschnitt, Kaltstart |

Lokal nachstellen: siehe `docs/lokale-vollvorschau.md` (Dev-Stack) – der Demo-Zuschnitt: `DATABASE_URL`, `TELVO_DEMO_MASTER_SECRET`, `TELVO_ALLOWED_ORIGINS=http://localhost:4173` setzen und `node scripts/render-bootstrap.mjs --start`; Website/Portal mit `TELVO_API_URL=http://127.0.0.1:8787/api/v1 TELVO_DEMO=1` bauen (`localhost` und `127.0.0.1` sind cross-site).

## Offene Punkte / zu prüfen beim ersten echten Deploy

- Ob der Render-Datenbankbenutzer Rollen anlegen und die Datenbank-Eigentümerschaft an `telvo_owner` übergeben darf (nicht aus der Doku belegt). Das Bootstrap fällt bei fehlender Eigentümerschaft auf direkte Rechtevergabe zurück und meldet es im Log; scheitert schon `CREATE ROLE`, bricht der Start mit klarer Meldung ab.
- Ob die interne Verbindungs-URL TLS verlangt (dann `PGSSLMODE=require` als Umgebungsvariable ergänzen).
- Client-IP hinter Render (`TELVO_TRUST_PROXY_HOPS=1`): stimmt die Annahme nicht, teilen sich Besucher ein Limit-Kontingent (Symptom: häufige 429). Dann `TELVO_ACCOUNT_LIMIT_SCALE` erhöhen oder Hops anpassen.
- Nicht geprüft: Safari/Firefox/Mobilgeräte; getestet wurde Chrome (Headless, CDP) lokal im Cross-Site-Zuschnitt `localhost` ↔ `127.0.0.1` ohne TLS.
