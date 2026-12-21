# Telvo-Designsystem

Lebendes Styleguide-Dokument. Quellen: `src/styles/tokens.css` (Tokens, eine Quelle für Website, Portal, Assist-Widget, Wizard), `src/styles/ui.css` (Kern: Buttons/Icons, auch Website), `src/styles/ui-app.css` (Portal-Komponenten), `src/styles/ui-kit.css` (dokumentierte, derzeit ungenutzte Bausteine – nur Styleguide), jeweils Präfix `tv-`, `src/styles/base.css` (Reset/Typografie), `src/components/icons.mjs` (Icon-Satz). Live-Ansicht aller Komponenten und Zustände: **`/styleguide.html`** (nur im Vorschau-Build `TELVO_PREVIEW=1`, `noindex`, nirgends verlinkt; Screenshots per `node scripts/qa-styleguide.mjs`).

## 1  Telvo-Designsprache (Prinzipien)
1. **Weiß ist die Fläche.** Seiten, Portal, Dialoge, Eingaben: `--bg` (#FFF). Abschnitte werden durch Weißraum getrennt; bei Bedarf eine ruhige Tönung (`--bg-subtle`, `--bg-tint`) – nie Beige/Creme.
2. **Waldgrün ist die Marke.** `--brand-900` (#0B3025) für Primäraktion, Überschriften und dunkle Flächen; `--brand-600/700` für Links, Auswahl und Fortschritt. Akzentfarben nur semantisch (Erfolg, Warnung, Fehler, Info).
3. **Struktur durch Typografie, nicht durch Kästen.** Größe, Gewicht und Abstand führen das Auge. Listenzeilen und Definitionslisten mit Haarlinie statt Karten; Kennzahlen als große Zahl ohne Rahmen.
4. **Eine Ebene.** Nie Karte in Karte, nie Rahmen und Schatten gleichzeitig. Schatten nur für Überlagerndes (Dialog, Menü, Toast) und für das aktive Segment.
5. **Ruhige Bewegung.** 120–360 ms, nur `transform`/`opacity`/Farbe; Rückmeldung (Hover, Druck, Laden) statt Show; `prefers-reduced-motion` schaltet alles ab.
6. **Zugänglich von Anfang an.** AA-Kontraste (Tabelle unten), sichtbarer Fokusring, Touch-Ziele ≥ 44 px, keine Information nur über Farbe.
7. **Eigenständig.** Manrope mit enger Laufweite in Überschriften, grüne Pfeile als Telvo-Geste (`--arrow`, Pfeil-Icon im Button), runde Pillen-Buttons, ein eigener Icon-Satz (1,75-px-Strich). Kein Template-/Admin-Look: keine Tabellen-Rasterlinien, keine Statuskästen um jeden Wert.

## 2  Tokens (`tokens.css`)
Aufbau: **1 Rohwerte → 2 Rollen → Typo/Spacing/… → 4 Legacy-Aliase.** In neuem CSS immer Rollen- bzw. Skalennamen verwenden.

| Gruppe | Tokens (Kernwerte) |
|---|---|
| Marke | `--brand-50…950`: 50 #F1F8F4 · 100 #E0F0E7 · 200 #C0E1CF · 300 #8FC8AA · 400 #52A67D · 500 #1F8F5F · 600 #17724D · 700 #125A3E · 800 #0E4431 · **900 #0B3025** · 950 #071F18 |
| Neutral | `--neutral-0…950`: 0 #FFF · 25 #FAFBFA · 50 #F5F7F6 · 100 #ECF0EE · 200 #E1E6E3 · 300 #CBD2CE · 400 #78827E · 500 #616B67 · 600 #505955 · 700 #3C4440 · 800 #262D2A · 900 #151C19 · 950 #101A17 |
| Semantik | je `success/warning/error/info`: `-bg` (Fläche) · `-border` · `-fg` (Text/Icon auf bg) · `-solid` (Vollfläche mit weißem Text, Icon) |
| Rollen Fläche | `--bg` Weiß · `--bg-subtle` · `--bg-muted` · `--bg-tint` · `--bg-inverse` (Waldgrün) · `--bg-inverse-2` |
| Rollen Text | `--fg` · `--fg-muted` · `--fg-subtle` · `--fg-brand` · `--fg-on-inverse` · `--fg-on-inverse-muted` |
| Linien / Fokus | `--border` (Haarlinie) · `--border-strong` · `--border-input` (≥ 3:1) · `--border-inverse` · `--focus` (Ring, auf Dunkel `--focus-inverse`) · `--overlay` |
| Typografie | `--font-sans` Manrope (selbst gehostet) · `--font-mono` · Größen `--fs-display` (2,75–4,75 rem) `--fs-h1` (2,25–3,5) `--fs-h2` (1,75–2,5) `--fs-h3` (1,25–1,625) `--fs-h4` 1,125 `--fs-lead` `--fs-body` 1 `--fs-small` .875 `--fs-label` .75 `--fs-num` · Gewichte `--fw-regular/medium/semibold/bold/display(700)/black(800)` · Zeilenhöhe `--lh-display` 1,04 · `--lh-heading` 1,15 · `--lh-snug` 1,3 · `--lh-ui` 1,4 · `--lh-body` 1,6 · Laufweite `--track-display` -.032em · `--track-heading` -.02em · `--track-ui` -.005em · `--track-label` .08em · Zahlen: Klasse `.tv-num`/`.tnum` (tabular-nums) |
| Spacing (4/8-Raster) | `--sp-1…32` = 4 · 8 · 12 · 16 · 20 · 24 · 32 · 40 · 48 · 64 · 80 · 96 · 128 px (`--sp-1,2,3,4,5,6,8,10,12,16,20,24,32`); `--section-y` fluid 4,5–8 rem |
| Radien | `--r-xs` 6 · `--r-sm` 10 · `--r-md` 14 · `--r-lg` 20 · `--r-xl` 28 · `--r-pill` |
| Schatten | `--shadow-sm` (1 px, segment) · `--shadow-md` (Menü) · `--shadow-lg` (Dialog, Toast) – sehr dezent |
| Rahmen | `--bw` 1 px · `--hairline` · `--hairline-strong` |
| Layout | `--container` 1200 · `--container-narrow` 720 · `--container-wide` 1320 · `--gutter` fluid · `--header-h` 76 · `--sidebar-w` 264 · **`--tab-h`** (mobile Tableiste, Safe-Area) · **`--action-h`** (Aktionsleiste Assistent-Editor) · Steuerhöhen `--ctl-h` 48 · `--ctl-h-sm` 44 · `--ctl-h-lg` 56 |
| Breakpoints | 360 · 390 · 768 · 1024 · 1280 · 1440 px (in `@media` als Zahl; mobil zuerst, `min-width`). Portal: Sidebar ab 1024 px, Tab-Bar darunter |
| Z-Index | `--z-base` 0 · `--z-sticky` 20 · `--z-header` 30 · `--z-fab` 45 (Assist) · `--z-dropdown` 50 · `--z-overlay` 60 · `--z-dialog` 70 · `--z-toast` 90 · `--z-skip` 100 |
| Bewegung | `--dur-fast` 120 ms · `--dur` 200 ms · `--dur-slow` 360 ms · `--ease` · `--ease-out` · `--ease-in-out` |

Feste Elemente unten (Portal): schwebende Elemente liegen bei `bottom: calc(var(--tab-h) + var(--action-h) + 1rem)` – Variablen und Verhalten sind unverändert.

### Legacy-Aliase (nicht in neuem CSS verwenden)
| Alt | zeigt auf | Hinweis |
|---|---|---|
| `--dark` | `--brand-900` | → `--brand-900` / `--bg-inverse` |
| `--dark-2` | `--neutral-950` | |
| `--green` | `--brand-500` | nur Icons/Grafik (Text darauf < 4,5:1) |
| `--green-strong` | `--brand-600` | → `--fg-brand` / `--brand-700` |
| `--green-bright` | #12A35F | nur Flächen (Play, Wellenform) |
| `--sage`, `--mint-2` | `--brand-100` | → `--brand-100` |
| `--mint` | `--brand-50` | → `--bg-tint` |
| **`--cream`** | **`--bg` (Weiß)** | Beige/Creme abgelöst |
| **`--beige`** | **`--neutral-100`** | Beige abgelöst (neutrales Hellgrau) |
| `--white` | #FFF | |
| `--hair`, `--line` | `--border` | |
| `--line-dark` | `--border-inverse` | |
| `--text` / `--muted` | `--fg` / `--fg-muted` | |
| `--error` / `--error-tint` | `--error-fg` / `--error-bg` | |
| `--on-dark-muted` | `--fg-on-inverse-muted` | |
Geänderte Werte der behaltenen Namen: `--r-sm/md/lg` (10/14/20 statt 12/20/28), Schatten (dezenter), `--muted` (dunkler, besser lesbar). Display-/H1-/H2-Gewicht 700 (vorher 800), Logo-Wortmarke bleibt 800.

## 3  Komponenten (`ui.css` · `ui-app.css` · `ui-kit.css`, Präfix `tv-`)

Ladeumfang (Performance): Die **Website** lädt nur `ui.css` (~3 KB, Buttons/Icons); das **Portal** lädt `ui.css` + `ui-app.css`; `ui-kit.css` (Bausteine, die weder Website noch Portal einsetzen) lädt nur die Styleguide-Vorschau. Wird ein Baustein aus `ui-kit.css` in Portal oder Website verwendet, die Regeln nach `ui-app.css` bzw. `ui.css` verschieben. Der Build (`scripts/css-min.mjs`) verkleinert die ausgelieferten CSS-Dateien (Kommentare/Leerraum); die Quellen bleiben lesbar.
| Komponente | Klassen | Verwendung |
|---|---|---|
| Container/Layout | `tv-container(--narrow/--wide)`, `tv-section(--tight/--subtle/--inverse)`, `tv-stack(--sm/--lg/--xl)`, `tv-cluster`, `tv-grid` (`--tv-min`), `tv-divider` | Abstände per Weißraum; Abschnitte abwechselnd weiß / `--subtle`, nicht beige |
| Flächen | `tv-surface(--tint)`, `tv-panel` | Eine Ebene. `tv-panel` (Haarlinie) nur ausnahmsweise, nie verschachteln |
| Typografie | `tv-display`, `tv-h1…h4`, `tv-lead`, `tv-body`, `tv-small`, `tv-label`, `tv-eyebrow`, `tv-num`, `tv-mono`, `tv-link`, `tv-prose` | Eine H1 je Seite; Zahlen immer `tv-num` |
| Button | `tv-btn` + `--primary`(Standard)/`--secondary`/`--soft`/`--ghost`/`--danger`/`--danger-quiet`/`--inverse`, `--sm`(44)/`--lg`(56)/`--block`, `is-loading` (+`aria-busy`), `tv-iconbtn` (`aria-label` Pflicht), `tv-btn__arrow` | Pro Ansicht genau eine Primäraktion; Danger nur im Bestätigungsdialog |
| Felder | `tv-field` (`__label`, `__hint`, `__error`, `.is-invalid`), `tv-input`, `tv-select`, `tv-textarea`, `tv-input-wrap` (Icon), `tv-check`, `tv-radio`, `tv-switch` (`role="switch"`), `tv-choice-group` (fieldset), `tv-option` (Auswahlzeile), `tv-form`, `tv-form__row`, `tv-form__actions` | Label immer sichtbar; Fehler: `aria-invalid="true"` + `aria-describedby`; Eingabeschrift 16 px |
| Badge/Status | `tv-badge(--brand/--success/--warning/--error/--info/--solid/--dot/--lg)`, `tv-dot(--success…)` | Kurzer Statustext, nie nur Farbe; keine Badge-Wolken |
| Alert/Banner | `tv-alert(--success/--warning/--error/--plain)` (`__body`, `__title`, `__actions`), `tv-banner` | `role="alert"` nur bei Fehlern, sonst `role="status"`; kein Rahmen, Tönung genügt |
| Tabs/Segmented | `tv-tabs` + `tv-tab` (`aria-selected`/`aria-current`), `tv-segmented` + `tv-segmented__btn` (`aria-pressed`) | Tabs für Ansichten, Segmented für Filter/Zeitraum |
| Listenzeile | `tv-list` + `tv-row` (`__lead`, `__main`, `__title`, `__meta`, `__end`), `tv-row` als `<a>`/`<button>` klickbar | Ersetzt Karten-Listen. Haarlinie nur zwischen Zeilen |
| Definitionsliste | `tv-dl` > `tv-dl__row` > `dt`/`dd` | Einstellungen/Details statt Formular-Karten |
| Section-Header | `tv-sechead` (`__text`, `__title`, `__desc`, `__actions`, `--page`) | Titel + Beschreibung + rechts Aktionen |
| Kennzahl | `tv-stats` > `tv-stat` (`__label`, `__value`, `__delta`) | Große Zahl, kein Rahmen |
| Fortschritt | `tv-progress` (`--tv-value`), `tv-stepper` > `tv-step` (`is-done`, `aria-current="step"`), `tv-checklist` | Onboarding/Wizard; `role="progressbar"` + `aria-valuenow` |
| Tabelle | `tv-table`, `tv-table--stack` (+ `data-label` an `td`) | Nur für echte tabellarische Daten; ab < 768 px Liste |
| Dialog/Sheet | `tv-dialog(--sm/--lg/--sheet)` (`__head`, `__title`, `__body`, `__actions`, `__close`) auf `<dialog>` | `showModal()`; Fokus-Rückgabe; Sheet = mobil von unten |
| Toast | `tv-toasts` > `tv-toast(--error)` | `role="status"`/`aria-live="polite"`, 3–5 s |
| Empty/Skeleton/Avatar | `tv-empty` (`__icon`, `__title`), `tv-skeleton(--text/--circle)`, `tv-avatar(--sm/--lg/--neutral)` | Leere Zustände immer mit nächster Aktion |
| Navigation | Website: `tv-nav` (`__inner/__links/__link/__end`, `is-scrolled`). Portal: `tv-app` > `tv-sidebar` + `tv-main`, `tv-sidenav(__item)`, `tv-tabbar(__item)` | Portal: Sidebar ab 1024 px, darunter Tab-Bar (Höhe `--tab-h`) |

Bestehende Klassen der Website/des Portals (`.btn`, `.card`, `.banner`, `.dialog`, `.form`, `.badge`, …) bleiben unverändert funktionsfähig; die Folgearbeit ersetzt sie schrittweise durch `tv-*` (keine Doppelimplementierung in neuem Code).

### Icons
Eine Quelle: `src/components/icons.mjs` (74 Symbole, 24er Raster, Strich 1,75, `currentColor`, runde Enden). Website: `icon('phone')` aus `ui.mjs` (Klasse `icon`, Größe über `tv-ic`, `tv-ic--sm/--lg/--xl`). Portal: `icon('phone')` aus `portal/js/core.js` (DOM-Aufbau via `DOMParser` auf festen Konstanten – kein `innerHTML`, CSP `script-src 'self'; style-src 'self'` konform; Datei `js/icons.js` wird vom Portal-Build aus derselben Quelle kopiert). Sprite: `/icons.svg#i-phone` (Website-Root und `portal/icons.svg`) für `<svg><use href>`. Neue Icons nur in `icons.mjs` ergänzen. Icons sind dekorativ (`aria-hidden`); allein stehende Icon-Buttons brauchen `aria-label`.

Namen: Navigation `arrow, arrow-left, arrow-up-right, external, chevron(-up/-left/-right), menu, close, more, plus, minus, search` · Status `check, check-circle, alert, x-circle, info, shield, lock, key` · Telefonie `phone, call-in, call-out, call-missed, hangup, mic, volume, play, pause, keypad, headset` · Kommunikation `chat, spark, mail, bell` · Portal `home, overview, list, settings, sliders, team, users, user, card, doc, calendar, clock, chart, pulse, building, pin, globe, link` · Aktionen `edit, trash, copy, download, upload, refresh, eye, out/logout` · Website `puzzle, hammer, scale, cart, briefcase, layers, code, calculator, sprout, bolt`.

## 4  Verwendungsregeln, Do / Don't
**Do**
- Seiten auf `--bg`; Absetzung per Abstand (`--sp-8…`, `--section-y`) oder `--bg-subtle`.
- Gruppen als Liste mit Haarlinien (`tv-list`/`tv-dl`) und einer Überschrift (`tv-sechead`).
- Eine Primäraktion je Ansicht; Sekundäres als `--secondary`/`--ghost`.
- Statusmeldungen als `tv-alert` (getönt, ohne Rahmen) mit Icon und Text.
- Zahlen mit `tv-num`; Datum/Uhrzeit/Beträge rechtsbündig in Tabellen.
- Fokusring nie entfernen (`:focus-visible`); Dialoge als `<dialog>`.

**Don't**
- Keine Beige-/Creme-Flächen, keine neuen Hex-Werte im Komponenten-CSS (nur Tokens).
- Keine Karte in Karte, kein Rahmen + Schatten + Tönung zugleich, keine Karte um einen einzelnen Wert.
- Keine Statusboxen für Informationen, die als Text genügen; keine Badge-Wolken.
- Keine Farbe als einzige Information (immer Text/Icon dazu); `--green`/`--brand-500` nie als Fließtext auf Weiß.
- Keine Inline-Styles im Portal (CSP `style-src 'self'`) – Werte über Klassen oder CSS-Variablen in Stylesheets.
- Keine externen Schriften/CDNs/Icon-Fonts.

## 5  Layout-Muster
- **Website-Abschnitt:** `tv-section` > `tv-container` > `tv-sechead` (+ Eyebrow) > Inhalt; abwechselnd weiß / `tv-section--subtle`; Dunkel (`--inverse`) höchstens für Demo und Abschluss-CTA.
- **Portal-Seite:** `tv-app` (Sidebar | `tv-main`); Seitenkopf `tv-sechead--page`; darunter `tv-stats`, dann Gruppen aus `tv-sechead` + `tv-list`; mobil Tab-Bar, Inhalt endet über `--tab-h + --action-h`.
- **Formularseite/Wizard:** Titel, ein `tv-form` (einspaltig mobil, `tv-form__row` ab Tablet), `tv-stepper`/`tv-progress`, Aktionen unten (`tv-form__actions`, mobil `--block`).
- **Einstellungen:** `tv-dl` mit Aktion rechts statt Formularkarte; Bearbeiten im `tv-dialog`/Sheet.

## 6  Barrierefreiheit
WCAG-AA-Kontraste für alle Token-Paare (Tabelle unten, per `node scripts/qa-design-tokens.mjs` geprüft, Exit ≠ 0 bei Verstoß). Fokus: 3 px Ring `--focus` (≥ 3:1 auf Weiß/neutral/tint), auf Dunkel `--focus-inverse`. Touch-Ziele ≥ 44 px (`--ctl-h-sm`; Checkbox/Radio/Switch: ganze Zeile). Eingabefeld-Rahmen `--border-input` ≥ 3:1 (WCAG 1.4.11). Formulare: sichtbares `<label>`, Hilfe/Fehler per `aria-describedby`, Fehler mit Icon + Text. Semantik: `<dialog>`, `fieldset/legend`, `role="switch"`, `aria-current`, `aria-selected`, `aria-pressed`, `progressbar`. `forced-colors` und `prefers-reduced-motion` berücksichtigt.

## 7  Bewegung
Hover/Fokus: Farbe 200 ms; Pfeil im Button wandert 3 px; Druck `scale(.98)` 120 ms; Tab-Unterstrich zieht sich 200 ms; Dialog 360 ms (Pop) bzw. Sheet von unten; Toast 360 ms; Skeleton-Shimmer 1,4 s; Ladeindikator im Button. Global schaltet `prefers-reduced-motion` in `base.css` alle Animationen/Übergänge ab. Scroll-Effekte der Website: `docs/motion.md` (unverändert).

## 8  Mapping auf die 10K-Kriterien (`docs/qa-10k-matrix.md`)
| # | Kriterium | Beitrag des Designsystems | Prüfung |
|---|---|---|---|
| 01 | Point of View | Prinzipien §1: weiß + Waldgrün, Typografie statt Kästen, Pillen/Pfeil-Geste, eigener Icon-Satz | Sichtprüfung `styleguide.html`, später je Seite |
| 02 | Typografie | Skala display–label, Gewichte, Tracking, `tabular-nums`, Manrope selbst gehostet | Eingabeschrift ≥ 16 px (`qa-wizard-cdp`), Sichtprüfung |
| 03 | Farbsystem | Brand-/Neutral-Skala, Semantik, Rollen; keine Hex-Werte im Komponenten-CSS; Beige/Creme nur Alias | `qa-design-tokens.mjs` (50/50 Paare), `grep` auf Hex (außerhalb `tokens.css`: 0 Treffer; Logo-SVG als Markenasset ausgenommen) |
| 04 | Hierarchie | Display → h4, Eyebrow/Label, `tv-sechead`, eine Primäraktion, Listenzeilen | Sichtprüfung, Card-Höhen (`qa-wizard-cdp`) |
| 05 | Bildsprache | Icon-Satz 1,75 px; Foto-Ausschnitte unverändert (Hero); keine dekorativen Elemente | Sichtprüfung |
| 06 | Bewegung | Dauer-/Easing-Tokens, Mikrointeraktionen, Reduced Motion | `qa-motion.mjs`, Reduced-Motion-Block der QA |
| 07 | Mobile | Tab-Bar `--tab-h`, Sheet, `tv-table--stack`, 44-px-Ziele, Breakpoints 360–1440 | `qa-styleguide.mjs` (390/768/1280: Überlauf, Ziele, Kontrast), `qa-cdp`-Audits |
| 08 | Unsichtbare Qualität | semantisches HTML, ARIA-Muster, `:focus-visible`, `forced-colors`, CSP-konforme Icons, kein zusätzliches JS im Portal | Kontrast, Tastatur, Build-/Testläufe (siehe Bericht) |

## 9  Pflege
- Neue Farbe/Größe: erst in `tokens.css`, dann `qa-design-tokens.mjs` (Paare eintragen), dann hier dokumentieren.
- Neue Komponente: `ui-app.css` (Portal) bzw. `ui.css` (nur wenn auch die Website sie braucht; Präfix `tv-`) + Abschnitt in `src/components/styleguide.mjs` (Zustände zeigen) + Zeile in §3.
- Nach jeder Änderung: `TELVO_PREVIEW=1 node scripts/build.mjs && node scripts/build-portal.mjs && node scripts/qa-styleguide.mjs`.

## 10  Kontrast-Tabelle (WCAG AA)
Erzeugt mit `node scripts/qa-design-tokens.mjs --md`. Text ≥ 4,5:1, UI-Elemente/Fokus ≥ 3:1; „Rahmen (dekorativ)“ ohne Mindestwert.

| Vordergrund | Hintergrund | Verwendung | Kontrast | Soll | Ergebnis |
|---|---|---|---|---|---|
| `--fg` #151C19 | `--bg` #FFFFFF | Fließtext, Überschriften | 17.33:1 | ≥ 4.5 | bestanden |
| `--fg-muted` #505955 | `--bg` #FFFFFF | sekundärer Text | 7.24:1 | ≥ 4.5 | bestanden |
| `--fg-subtle` #616B67 | `--bg` #FFFFFF | Metazeilen, Platzhalter | 5.52:1 | ≥ 4.5 | bestanden |
| `--fg-brand` #125A3E | `--bg` #FFFFFF | Links, Marken-Text | 8.21:1 | ≥ 4.5 | bestanden |
| `--focus` #17724D | `--bg` #FFFFFF | Fokusring | 5.91:1 | ≥ 3 | bestanden |
| `--border-input` #78827E | `--bg` #FFFFFF | Eingabefeld-Rahmen / Checkbox | 3.97:1 | ≥ 3 | bestanden |
| `--fg` #151C19 | `--bg-subtle` #F5F7F6 | Fließtext, Überschriften | 16.10:1 | ≥ 4.5 | bestanden |
| `--fg-muted` #505955 | `--bg-subtle` #F5F7F6 | sekundärer Text | 6.73:1 | ≥ 4.5 | bestanden |
| `--fg-subtle` #616B67 | `--bg-subtle` #F5F7F6 | Metazeilen, Platzhalter | 5.13:1 | ≥ 4.5 | bestanden |
| `--fg-brand` #125A3E | `--bg-subtle` #F5F7F6 | Links, Marken-Text | 7.63:1 | ≥ 4.5 | bestanden |
| `--focus` #17724D | `--bg-subtle` #F5F7F6 | Fokusring | 5.50:1 | ≥ 3 | bestanden |
| `--border-input` #78827E | `--bg-subtle` #F5F7F6 | Eingabefeld-Rahmen / Checkbox | 3.69:1 | ≥ 3 | bestanden |
| `--fg` #151C19 | `--bg-muted` #ECF0EE | Fließtext, Überschriften | 15.07:1 | ≥ 4.5 | bestanden |
| `--fg-muted` #505955 | `--bg-muted` #ECF0EE | sekundärer Text | 6.30:1 | ≥ 4.5 | bestanden |
| `--fg-subtle` #616B67 | `--bg-muted` #ECF0EE | Metazeilen, Platzhalter | 4.80:1 | ≥ 4.5 | bestanden |
| `--fg-brand` #125A3E | `--bg-muted` #ECF0EE | Links, Marken-Text | 7.14:1 | ≥ 4.5 | bestanden |
| `--focus` #17724D | `--bg-muted` #ECF0EE | Fokusring | 5.14:1 | ≥ 3 | bestanden |
| `--border-input` #78827E | `--bg-muted` #ECF0EE | Eingabefeld-Rahmen / Checkbox | 3.45:1 | ≥ 3 | bestanden |
| `--fg` #151C19 | `--bg-tint` #F1F8F4 | Fließtext, Überschriften | 16.07:1 | ≥ 4.5 | bestanden |
| `--fg-muted` #505955 | `--bg-tint` #F1F8F4 | sekundärer Text | 6.71:1 | ≥ 4.5 | bestanden |
| `--fg-subtle` #616B67 | `--bg-tint` #F1F8F4 | Metazeilen, Platzhalter | 5.11:1 | ≥ 4.5 | bestanden |
| `--fg-brand` #125A3E | `--bg-tint` #F1F8F4 | Links, Marken-Text | 7.61:1 | ≥ 4.5 | bestanden |
| `--focus` #17724D | `--bg-tint` #F1F8F4 | Fokusring | 5.48:1 | ≥ 3 | bestanden |
| `--border-input` #78827E | `--bg-tint` #F1F8F4 | Eingabefeld-Rahmen / Checkbox | 3.68:1 | ≥ 3 | bestanden |
| `--fg-on-inverse` #FFFFFF | `--bg-inverse` #0B3025 | Text auf Marken-Fläche (Primärbutton) | 14.35:1 | ≥ 4.5 | bestanden |
| `--fg-on-inverse-muted` rgba(255,255,255,.78) | `--bg-inverse` #0B3025 | sekundärer Text auf Marken-Fläche | 9.26:1 | ≥ 4.5 | bestanden |
| `--focus-inverse` #FFFFFF | `--bg-inverse` #0B3025 | Fokusring auf Dunkel | 14.35:1 | ≥ 3 | bestanden |
| `--fg-on-inverse` #FFFFFF | `--bg-inverse-2` #101A17 | Text auf Dunkel (Toast) | 17.76:1 | ≥ 4.5 | bestanden |
| `--fg-on-inverse` #FFFFFF | `--brand-600` #17724D | Weiß auf Brand-600 (Button „green“) | 5.91:1 | ≥ 4.5 | bestanden |
| `--brand-500` #1F8F5F | `--bg` #FFFFFF | Brand-500 nur für Icons/Grafik/große Schrift | 4.08:1 | ≥ 3 | bestanden |
| `--success-fg` #125A3E | `--success-bg` #EAF6EF | success: Text auf Fläche (Alert, Badge) | 7.40:1 | ≥ 4.5 | bestanden |
| `--success-fg` #125A3E | `--bg` #FFFFFF | success: Text auf Weiß (Fehlermeldung) | 8.21:1 | ≥ 4.5 | bestanden |
| `--success-border` #B5DDC6 | `--success-bg` #EAF6EF | success: Rahmen (dekorativ, kein Mindestwert) | 1.34:1 | – | bestanden |
| `--fg-on-inverse` #FFFFFF | `--success-solid` #17724D | success: Weiß auf Vollfläche (Danger-Button, Badge solid) | 5.91:1 | ≥ 4.5 | bestanden |
| `--success-solid` #17724D | `--bg` #FFFFFF | success: Vollfarbe als Icon/Rahmen auf Weiß | 5.91:1 | ≥ 3 | bestanden |
| `--warning-fg` #7C4A00 | `--warning-bg` #FFF5E1 | warning: Text auf Fläche (Alert, Badge) | 6.84:1 | ≥ 4.5 | bestanden |
| `--warning-fg` #7C4A00 | `--bg` #FFFFFF | warning: Text auf Weiß (Fehlermeldung) | 7.40:1 | ≥ 4.5 | bestanden |
| `--warning-border` #F0CF92 | `--warning-bg` #FFF5E1 | warning: Rahmen (dekorativ, kein Mindestwert) | 1.38:1 | – | bestanden |
| `--fg-on-inverse` #FFFFFF | `--warning-solid` #9A5B00 | warning: Weiß auf Vollfläche (Danger-Button, Badge solid) | 5.43:1 | ≥ 4.5 | bestanden |
| `--warning-solid` #9A5B00 | `--bg` #FFFFFF | warning: Vollfarbe als Icon/Rahmen auf Weiß | 5.43:1 | ≥ 3 | bestanden |
| `--error-fg` #A3201A | `--error-bg` #FDEEEC | error: Text auf Fläche (Alert, Badge) | 6.70:1 | ≥ 4.5 | bestanden |
| `--error-fg` #A3201A | `--bg` #FFFFFF | error: Text auf Weiß (Fehlermeldung) | 7.56:1 | ≥ 4.5 | bestanden |
| `--error-border` #F0C0BC | `--error-bg` #FDEEEC | error: Rahmen (dekorativ, kein Mindestwert) | 1.44:1 | – | bestanden |
| `--fg-on-inverse` #FFFFFF | `--error-solid` #B3261E | error: Weiß auf Vollfläche (Danger-Button, Badge solid) | 6.54:1 | ≥ 4.5 | bestanden |
| `--error-solid` #B3261E | `--bg` #FFFFFF | error: Vollfarbe als Icon/Rahmen auf Weiß | 6.54:1 | ≥ 3 | bestanden |
| `--info-fg` #1A5A9E | `--info-bg` #EBF3FC | info: Text auf Fläche (Alert, Badge) | 6.25:1 | ≥ 4.5 | bestanden |
| `--info-fg` #1A5A9E | `--bg` #FFFFFF | info: Text auf Weiß (Fehlermeldung) | 7.00:1 | ≥ 4.5 | bestanden |
| `--info-border` #BDD5EF | `--info-bg` #EBF3FC | info: Rahmen (dekorativ, kein Mindestwert) | 1.35:1 | – | bestanden |
| `--fg-on-inverse` #FFFFFF | `--info-solid` #1F63AE | info: Weiß auf Vollfläche (Danger-Button, Badge solid) | 6.08:1 | ≥ 4.5 | bestanden |
| `--info-solid` #1F63AE | `--bg` #FFFFFF | info: Vollfarbe als Icon/Rahmen auf Weiß | 6.08:1 | ≥ 3 | bestanden |

## 11  Website-Muster (Redesign)
- **Abwechslung:** Abschnitte weiß ↔ `tv-section--subtle` (`.section--subtle`); dunkel (`--bg-inverse`) nur für „Live erleben“, Abschluss-CTA; Footer weiß mit Haarlinie.
- **Statt Kartenraster:** Spalten mit `border-top` (Vertrauen, Funktionen, Ablauf), Listenzeilen (Branchen `.cards`, Integrationen `.integ__cell`), Definitionslisten (Preis-Erklärung, Kontakt, Zusammenfassung).
- **Buttons:** `button()` in `ui.mjs` liefert `btn tv-btn tv-btn--{variant}`; Varianten primary/secondary/ghost/soft/inverse/glass (glass = transparent auf dunkel, in `components.css`); `ic:'arrow'` setzt den Pfeil hinter den Text. `.btn` bleibt Hook-Klasse für JS/QA.
- **Hinweise:** Entwurf/Platzhalter/Vorschau im Warnton (`--warning-bg/-fg`), Erfolg/Fehler getönt ohne Rahmen.
- **Wizard:** kein Kartenrahmen, Spalte 40 rem, Segment-Fortschritt, sticky Navigation mit Vollbreiten-Hintergrund (`::before`) und Safe-Area.
- **Preis-Hervorhebung:** mittlerer Tarif als einzige dunkle Fläche in der Preisreihe (Button `inverse`).

## Portalmuster (Kundenportal)

- App-Shell: `div.shell.tv-app` mit weißer Seitenleiste (`tv-sidebar`/`tv-sidenav`, ab 1024 px) und Tab-Leiste (`tv-tabbar`, darunter) plus „Mehr“-Blatt.
- `pageHead()` (core.js): Seitenkopf mit Titel, Lead und genau einer Hauptaktion.
- `.card` bleibt als Hook, ist aber flach (Haarlinie statt Kasten). Trennung durch Weißraum, Listenzeilen (`tv-row`, `tv-list`) und Definitionslisten (`.kv`).
- Übersicht: Hero „Nächster Schritt“ mit Fortschritt, Statuszeile (`.statusline`), Anrufliste, offene Schritte als Checkliste.
- Einrichtung: `.onb-progress` plus `.onb-focus` (ein aktueller Schritt), übrige Schritte als kompakte Liste „Alle Schritte“.
- Assistent: Abschnitte als `details.sect` (nur „Unternehmen“ anfangs offen), Navigation per Chips, Aktionsleiste mit Speicherstatus.
- Tarif: Spalten (`.plan`, `--cur`, `--rec`), Intervallwahl als Segment (`.seg`).
- Anmeldung: geteiltes Layout (`.auth`, dunkles Markenpanel plus weißes Formular).
- `pillCls(kind)` ordnet Statuskürzel den `tv-badge`-Tönen zu; Toasts, Banner und Dialoge nutzen `tv-toast`, `tv-alert`, `tv-dialog`.
