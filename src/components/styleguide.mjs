/* Styleguide-Seite (nur Vorschau-Build, noindex, nicht verlinkt). Zeigt alle Tokens, Komponenten und Zustände aus tokens.css / ui.css.
   Farbfelder und Skalen werden beim Build aus tokens.css gelesen – die Seite bleibt damit automatisch aktuell. */
import { readFile } from 'node:fs/promises';
import { esc, icon, logoMark } from './ui.mjs';
import { iconNames } from './icons.mjs';

const ic = (n, c = '') => icon(n, c);
const sec = (id, title, body, desc = '') => `<section class="sg-sec" id="${id}"><div class="tv-sechead tv-sechead--page"><div class="tv-sechead__text"><h2 class="tv-sechead__title">${title}</h2>${desc ? `<p class="tv-sechead__desc">${desc}</p>` : ''}</div></div>${body}</section>`;
const demo = (label, html, cls = '') => `<div class="sg-demo-wrap"><p class="tv-label">${label}</p><div class="sg-demo ${cls}">${html}</div></div>`;

export async function styleguideBody(root) {
  const css = await readFile(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  const names = (re) => [...css.matchAll(re)].map((m) => m[1]);
  const scale = (prefix) => names(new RegExp(`(--${prefix}-\\d+):`, 'g'));
  const sw = (n) => `<li class="sg-sw"><span class="sg-sw__c sg-bg${n}"></span><code>${n}</code></li>`;
  const swatches = (list) => `<ul class="sg-swatches">${list.map(sw).join('')}</ul>`;
  const sem = ['success', 'warning', 'error', 'info'].map((k) => `<div class="sg-sem">${['bg', 'border', 'fg', 'solid'].map((p) => sw(`--${k}-${p}`)).join('')}</div>`).join('');
  const roles = ['--bg', '--bg-subtle', '--bg-muted', '--bg-tint', '--bg-inverse', '--fg', '--fg-muted', '--fg-subtle', '--fg-brand', '--border', '--border-strong', '--border-input', '--focus'];

  const colors = sec('farben', 'Farben', `
    <h3 class="tv-h4">Marke – Waldgrün</h3>${swatches(scale('brand'))}
    <h3 class="tv-h4">Neutral</h3>${swatches(scale('neutral'))}
    <h3 class="tv-h4">Semantik (bg · border · fg · solid)</h3><div class="sg-sems">${sem}</div>
    <h3 class="tv-h4">Rollen</h3>${swatches(roles)}`, 'Weiß ist die Fläche. Waldgrün ist Marke und Primäraktion. Semantikfarben nur mit Bedeutung (Erfolg, Warnung, Fehler, Info).');

  const type = sec('typografie', 'Typografie', `
    <div class="tv-stack tv-stack--lg">
      <p class="tv-display">Display – Telvo</p><p class="tv-h1">H1 Heading Seitentitel</p><p class="tv-h2">H2 Abschnittstitel</p><p class="tv-h3">H3 Unterabschnitt</p><p class="tv-h4">H4 Gruppentitel</p>
      <p class="tv-lead">Lead: Ein ruhiger Einleitungstext, der den Abschnitt in ein bis zwei Zeilen erklärt.</p>
      <p class="tv-body">Body 16/1,6 – Fließtext in Manrope Regular. Telvo nimmt Anrufe rund um die Uhr an und erfasst Anliegen strukturiert.</p>
      <p class="tv-small">Small 14 px – sekundäre Information, Hilfetext.</p>
      <p class="tv-label">Label – Überschrift in Versalien</p>
      <p class="tv-num tv-h2">1.284,50 € · 07:42 · 98 %</p><p class="tv-mono">+49 30 1234567 · tv_5f3a</p>
    </div>`, 'Manrope (selbst gehostet, variabel 200–800). Display/H1/H2 Gewicht 700, enges Tracking; Zahlen immer tabellarisch.');

  const buttons = sec('buttons', 'Buttons', `
    ${demo('Varianten', `<button class="tv-btn tv-btn--primary" type="button">Primär</button><button class="tv-btn tv-btn--secondary" type="button">Sekundär</button><button class="tv-btn tv-btn--soft" type="button">Soft</button><button class="tv-btn tv-btn--ghost" type="button">Ghost</button><button class="tv-btn tv-btn--danger" type="button">Löschen</button><button class="tv-btn tv-btn--danger-quiet" type="button">Entfernen</button>`)}
    ${demo('Größen und Icons', `<button class="tv-btn tv-btn--sm" type="button">Klein (44)</button><button class="tv-btn" type="button">Standard (48)</button><button class="tv-btn tv-btn--lg" type="button">Groß (56)</button><button class="tv-btn" type="button">${ic('phone')}Demo anrufen</button><button class="tv-btn" type="button">Weiter ${ic('arrow', 'tv-btn__arrow')}</button><button class="tv-iconbtn tv-iconbtn--filled" type="button" aria-label="Einstellungen">${ic('settings')}</button>`)}
    ${demo('Zustände', `<button class="tv-btn" type="button" disabled>Deaktiviert</button><button class="tv-btn is-loading" type="button" aria-busy="true">Speichern</button><button class="tv-btn tv-btn--secondary is-loading" type="button" aria-busy="true">Lädt</button><a class="tv-link" href="#farben">Textlink ${ic('arrow')}</a>`)}
    ${demo('Auf dunkler Fläche', `<button class="tv-btn tv-btn--inverse" type="button">Jetzt einrichten</button><button class="tv-btn tv-btn--ghost" type="button">Mehr erfahren</button>`, 'sg-dark')}`);

  const forms = sec('formulare', 'Formularelemente', `
    <form class="tv-form sg-form">
      <div class="tv-form__row">
        <div class="tv-field"><label class="tv-field__label" for="sg-a">Firmenname</label><input class="tv-input" id="sg-a" placeholder="z. B. Muster GmbH"><span class="tv-field__hint">Erscheint in der Begrüßung.</span></div>
        <div class="tv-field"><label class="tv-field__label" for="sg-b">E-Mail <span class="tv-opt">(optional)</span></label><div class="tv-input-wrap">${ic('mail')}<input class="tv-input" id="sg-b" type="email" value="kontakt@beispiel.de"></div></div>
      </div>
      <div class="tv-form__row">
        <div class="tv-field is-invalid"><label class="tv-field__label" for="sg-c">Rufnummer</label><input class="tv-input" id="sg-c" aria-invalid="true" aria-describedby="sg-c-e" value="12 abc"><span class="tv-field__error" id="sg-c-e">${ic('alert')}Bitte eine gültige Rufnummer eingeben.</span></div>
        <div class="tv-field"><label class="tv-field__label" for="sg-d">Branche</label><select class="tv-select" id="sg-d"><option>Handwerk</option><option>Praxis</option><option>Kanzlei</option></select></div>
      </div>
      <div class="tv-form__row"><div class="tv-field"><label class="tv-field__label" for="sg-e">Deaktiviert</label><input class="tv-input" id="sg-e" value="Nicht änderbar" disabled></div><div class="tv-field"><label class="tv-field__label" for="sg-f">Nachricht</label><textarea class="tv-textarea" id="sg-f" placeholder="Ihre Nachricht …"></textarea></div></div>
      <fieldset class="tv-choice-group"><legend>Weiterleitung</legend>
        <label class="tv-radio"><input type="radio" name="sg-r" checked><span>Immer weiterleiten<small>Auch außerhalb der Geschäftszeiten.</small></span></label>
        <label class="tv-radio"><input type="radio" name="sg-r"><span>Nur bei Notfällen</span></label>
        <label class="tv-radio"><input type="radio" name="sg-r" disabled><span>Nicht verfügbar</span></label>
      </fieldset>
      <div class="tv-stack tv-stack--sm"><label class="tv-check"><input type="checkbox" checked><span>Rückruf per E-Mail bestätigen</span></label><label class="tv-check"><input type="checkbox"><span>Datenschutzhinweis gelesen</span></label><label class="tv-switch"><span>Anrufe aufzeichnen<small>Nur mit Einwilligung der Anrufenden.</small></span><input type="checkbox" role="switch" checked></label></div>
      <div class="tv-grid sg-options"><label class="tv-option"><input type="radio" name="sg-o" checked><span><strong>Starter</strong><br><span class="tv-small">Für den Einstieg</span></span></label><label class="tv-option"><input type="radio" name="sg-o"><span><strong>Business</strong><br><span class="tv-small">Mit Terminbuchung</span></span></label></div>
    </form>`);

  const status = sec('status', 'Badges, Alerts, Banner', `
    ${demo('Badges', ['', 'brand', 'success', 'warning', 'error', 'info'].map((k) => `<span class="tv-badge${k ? ' tv-badge--' + k : ''} tv-badge--dot">${{ '': 'Neutral', brand: 'Marke', success: 'Aktiv', warning: 'Prüfen', error: 'Fehler', info: 'Hinweis' }[k]}</span>`).join('') + `<span class="tv-badge tv-badge--solid">Neu</span><span class="tv-badge tv-badge--success">${ic('check')}Verbunden</span><span class="tv-dot tv-dot--success"></span> Erreichbar`)}
    <div class="tv-stack">
      <div class="tv-alert">${ic('info')}<div class="tv-alert__body"><span class="tv-alert__title">Hinweis</span><p>Änderungen werden nach dem Speichern übernommen.</p></div></div>
      <div class="tv-alert tv-alert--success" role="status">${ic('check-circle')}<div class="tv-alert__body"><span class="tv-alert__title">Gespeichert</span><p>Ihre Einstellungen sind aktiv.</p></div></div>
      <div class="tv-alert tv-alert--warning">${ic('alert')}<div class="tv-alert__body"><span class="tv-alert__title">Rufnummer fehlt</span><p>Ohne Rufnummer kann Telvo keine Anrufe annehmen.</p><div class="tv-alert__actions"><button class="tv-btn tv-btn--secondary tv-btn--sm" type="button">Jetzt ergänzen</button></div></div></div>
      <div class="tv-alert tv-alert--error" role="alert">${ic('x-circle')}<div class="tv-alert__body"><span class="tv-alert__title">Verbindung fehlgeschlagen</span><p>Bitte später erneut versuchen.</p></div></div>
      <div class="tv-banner">${ic('info', 'tv-ic--sm')}<span><strong>Demo</strong> – simulierte Anbieter, keine echten Anrufe.</span></div>
    </div>`);

  const nav = sec('navigation', 'Tabs, Segmented, Navigation', `
    ${demo('Tabs (Unterstrich)', `<div class="tv-tabs" role="tablist" data-sg-tabs style="width:100%"><button class="tv-tab" role="tab" aria-selected="true">Übersicht</button><button class="tv-tab" role="tab" aria-selected="false">Gespräche</button><button class="tv-tab" role="tab" aria-selected="false">Einstellungen</button></div>`.replace(' style="width:100%"', ''))}
    ${demo('Segmented Control', `<div class="tv-segmented" role="group" aria-label="Zeitraum" data-sg-seg><button class="tv-segmented__btn" aria-pressed="true">7 Tage</button><button class="tv-segmented__btn" aria-pressed="false">30 Tage</button><button class="tv-segmented__btn" aria-pressed="false">Jahr</button></div>`)}
    ${demo('Top-Nav (Website)', `<header class="tv-nav is-scrolled sg-static"><div class="tv-nav__inner">${logoMark(30)}<strong class="sg-word">Telvo</strong><ul class="tv-nav__links"><li><a class="tv-nav__link" href="#navigation" aria-current="page">Produkt</a></li><li><a class="tv-nav__link" href="#navigation">Preise</a></li><li><a class="tv-nav__link" href="#navigation">FAQ</a></li></ul><div class="tv-nav__end"><a class="tv-btn tv-btn--ghost tv-btn--sm" href="#navigation">Anmelden</a><a class="tv-btn tv-btn--sm" href="#navigation">Jetzt einrichten</a></div></div></header>`, 'sg-flush')}
    ${demo('Sidebar (Portal ab 1024 px) und Tab-Bar (mobil)', `<nav class="tv-sidenav sg-side" aria-label="Portal"><a class="tv-sidenav__item" href="#navigation" aria-current="page">${ic('overview')}Übersicht</a><a class="tv-sidenav__item" href="#navigation">${ic('call-in')}Gespräche</a><a class="tv-sidenav__item" href="#navigation">${ic('chat')}Telvo Assist</a><a class="tv-sidenav__item" href="#navigation">${ic('team')}Team</a><a class="tv-sidenav__item" href="#navigation">${ic('card')}Tarif</a></nav><nav class="tv-tabbar sg-tabbar" aria-label="Portal mobil"><a class="tv-tabbar__item" href="#navigation" aria-current="page">${ic('overview')}Übersicht</a><a class="tv-tabbar__item" href="#navigation">${ic('call-in')}Gespräche</a><a class="tv-tabbar__item" href="#navigation">${ic('chat')}Assist</a><a class="tv-tabbar__item" href="#navigation">${ic('more')}Mehr</a></nav>`)}`);

  const rows = ['Anruf von Familie Wagner|Terminwunsch Dienstag|vor 12 Min|call-in|brand', 'Anruf von Praxis Dr. Lenz|Rückruf erbeten|vor 2 Std|call-in|', 'Verpasster Anruf|Keine Nachricht|Gestern|call-missed|'];
  const lists = sec('listen', 'Listenzeilen, Definitionslisten, Tabelle', `
    <div class="sg-narrow"><ul class="tv-list">${rows.map((r) => { const [t, m, e, i, b] = r.split('|'); return `<li><a class="tv-row" href="#listen"><span class="tv-row__lead${b ? ' tv-row__lead--brand' : ''}">${ic(i)}</span><span class="tv-row__main"><span class="tv-row__title">${t}</span><span class="tv-row__meta">${m}</span></span><span class="tv-row__end">${e}${ic('chevron-right')}</span></a></li>`; }).join('')}</ul></div>
    <h3 class="tv-h4">Definitionsliste</h3>
    <dl class="tv-dl sg-narrow"><div class="tv-dl__row"><dt>Firma</dt><dd>Muster GmbH</dd></div><div class="tv-dl__row"><dt>Rufnummer</dt><dd class="tv-num">+49 30 1234567</dd></div><div class="tv-dl__row"><dt>Status</dt><dd><span class="tv-badge tv-badge--success tv-badge--dot">Aktiv</span></dd></div></dl>
    <h3 class="tv-h4">Tabelle → mobil Liste (.tv-table--stack)</h3>
    <table class="tv-table tv-table--stack"><thead><tr><th>Datum</th><th>Anrufer</th><th>Dauer</th><th class="tv-num">Kosten</th></tr></thead><tbody>
      <tr><td data-label="Datum">12.05. 09:14</td><td data-label="Anrufer">Familie Wagner</td><td data-label="Dauer" class="tv-num">02:41</td><td data-label="Kosten" class="tv-num">0,82 €</td></tr>
      <tr><td data-label="Datum">11.05. 16:02</td><td data-label="Anrufer">Dr. Lenz</td><td data-label="Dauer" class="tv-num">01:07</td><td data-label="Kosten" class="tv-num">0,34 €</td></tr></tbody></table>`);

  const data = sec('daten', 'Section-Header, Kennzahlen, Fortschritt', `
    <div class="tv-sechead"><div class="tv-sechead__text"><h3 class="tv-sechead__title">Gespräche diese Woche</h3><p class="tv-sechead__desc">Alle angenommenen Anrufe im Überblick.</p></div><div class="tv-sechead__actions"><button class="tv-btn tv-btn--secondary tv-btn--sm" type="button">${ic('download')}Export</button></div></div>
    <div class="tv-stats"><div class="tv-stat"><span class="tv-stat__label">Anrufe</span><span class="tv-stat__value">128</span><span class="tv-stat__delta tv-stat__delta--up">${ic('arrow-up-right')}+12 %</span></div><div class="tv-stat"><span class="tv-stat__label">Ø Dauer</span><span class="tv-stat__value">2:41<small>min</small></span></div><div class="tv-stat"><span class="tv-stat__label">Rückrufe offen</span><span class="tv-stat__value">7</span></div><div class="tv-stat"><span class="tv-stat__label">Minuten im Tarif</span><span class="tv-stat__value">412<small>/ 600</small></span></div></div>
    <div class="sg-narrow tv-stack tv-stack--lg"><div><div class="tv-progress__meta"><span>Einrichtung</span><span class="tv-num">4 von 6</span></div><div class="tv-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="67" aria-label="Einrichtung"><span class="sg-w67"></span></div></div>
    <ol class="tv-stepper"><li class="tv-step is-done"><span class="tv-step__label">Firma</span></li><li class="tv-step is-done"><span class="tv-step__label">Leistungen</span></li><li class="tv-step" aria-current="step"><span class="tv-step__label">Zeiten</span></li><li class="tv-step"><span class="tv-step__label">Prüfen</span></li></ol>
    <ul class="tv-checklist"><li class="tv-checklist__item is-done"><span class="tv-checklist__mark">${ic('check')}</span><span class="tv-row__main"><span class="tv-row__title">Firmendaten</span><span class="tv-row__meta">Vollständig</span></span></li><li class="tv-checklist__item"><span class="tv-checklist__mark">${ic('check')}</span><span class="tv-row__main"><span class="tv-row__title">Rufnummer verbinden</span><span class="tv-row__meta">Noch offen</span></span></li></ul></div>`);

  const overlay = sec('overlays', 'Dialog, Sheet, Toast, Empty State, Skeleton, Avatar', `
    ${demo('Dialog (Statische Ansicht; Buttons öffnen den echten Dialog)', `<dialog class="tv-dialog tv-dialog--sm sg-dlg" open aria-labelledby="sg-dt"><div class="tv-dialog__head"><h3 class="tv-dialog__title" id="sg-dt">Gespräch löschen?</h3><button class="tv-iconbtn tv-dialog__close" type="button" aria-label="Schließen">${ic('close')}</button></div><p class="tv-dialog__body">Dieser Vorgang kann nicht rückgängig gemacht werden.</p><div class="tv-dialog__actions"><button class="tv-btn tv-btn--secondary tv-btn--sm" type="button">Abbrechen</button><button class="tv-btn tv-btn--danger tv-btn--sm" type="button">Löschen</button></div></dialog>`, 'sg-dlgbox')}
    <div class="tv-cluster"><button class="tv-btn tv-btn--secondary" type="button" data-sg-dialog="sg-modal">Dialog öffnen</button><button class="tv-btn tv-btn--secondary" type="button" data-sg-dialog="sg-sheet">Sheet öffnen (mobil von unten)</button><button class="tv-btn tv-btn--secondary" type="button" data-sg-toast>Toast zeigen</button></div>
    <dialog class="tv-dialog" id="sg-modal" aria-labelledby="sg-mt"><div class="tv-dialog__head"><h3 class="tv-dialog__title" id="sg-mt">Team-Mitglied einladen</h3><button class="tv-iconbtn tv-dialog__close" type="button" aria-label="Schließen" data-sg-close>${ic('close')}</button></div><div class="tv-field"><label class="tv-field__label" for="sg-m">E-Mail</label><input class="tv-input" id="sg-m" type="email"></div><div class="tv-dialog__actions"><button class="tv-btn tv-btn--secondary tv-btn--sm" type="button" data-sg-close>Abbrechen</button><button class="tv-btn tv-btn--sm" type="button" data-sg-close>Einladen</button></div></dialog>
    <dialog class="tv-dialog tv-dialog--sheet" id="sg-sheet" aria-labelledby="sg-st"><div class="tv-dialog__head"><h3 class="tv-dialog__title" id="sg-st">Mehr</h3><button class="tv-iconbtn tv-dialog__close" type="button" aria-label="Schließen" data-sg-close>${ic('close')}</button></div><ul class="tv-list"><li><a class="tv-row" href="#overlays"><span class="tv-row__lead">${ic('team')}</span><span class="tv-row__main"><span class="tv-row__title">Team</span></span><span class="tv-row__end">${ic('chevron-right')}</span></a></li><li><a class="tv-row" href="#overlays"><span class="tv-row__lead">${ic('logout')}</span><span class="tv-row__main"><span class="tv-row__title">Abmelden</span></span></a></li></ul></dialog>
    <div class="tv-toasts" data-sg-toasts role="status" aria-live="polite"></div>
    <div class="tv-grid sg-three">
      <div class="tv-empty">${`<span class="tv-empty__icon">${ic('call-in')}</span>`}<h3 class="tv-empty__title">Noch keine Gespräche</h3><p>Sobald Telvo den ersten Anruf annimmt, erscheint er hier.</p><button class="tv-btn tv-btn--secondary tv-btn--sm" type="button">Demo anrufen</button></div>
      <div class="tv-stack"><span class="tv-skeleton tv-skeleton--text sg-w60"></span><span class="tv-skeleton tv-skeleton--text"></span><span class="tv-skeleton tv-skeleton--text sg-w80"></span><span class="tv-skeleton sg-h4"></span></div>
      <div class="tv-cluster"><span class="tv-avatar tv-avatar--sm">MW</span><span class="tv-avatar">AB</span><span class="tv-avatar tv-avatar--lg">TL</span><span class="tv-avatar tv-avatar--neutral">${ic('user')}</span></div>
    </div>`);

  const surf = sec('flaechen', 'Flächen und Abstände', `
    <div class="tv-grid sg-three"><div class="tv-surface"><strong>.tv-surface</strong><p class="tv-small">Ruhige Tönung statt Rahmen.</p></div><div class="tv-surface tv-surface--tint"><strong>.tv-surface--tint</strong><p class="tv-small">Grüne Tönung für Hervorhebung.</p></div><div class="tv-panel"><strong>.tv-panel</strong><p class="tv-small">Haarlinie – nur ausnahmsweise, nie verschachteln.</p></div></div>
    <div class="sg-radii"><span class="sg-r sg-r-xs">xs 6</span><span class="sg-r sg-r-sm">sm 10</span><span class="sg-r sg-r-md">md 14</span><span class="sg-r sg-r-lg">lg 20</span><span class="sg-r sg-r-xl">xl 28</span><span class="sg-r sg-r-pill">pill</span></div>
    <div class="sg-radii"><span class="sg-r sg-sh-sm">shadow-sm</span><span class="sg-r sg-sh-md">shadow-md</span><span class="sg-r sg-sh-lg">shadow-lg</span></div>`);

  const icons = sec('icons', 'Icons', `<ul class="sg-icons">${iconNames().map((n) => `<li>${ic(n, 'tv-ic--lg')}<code>${n}</code></li>`).join('')}</ul>`, '24er Raster, Strich 1,75 px, currentColor. Quelle: src/components/icons.mjs (Website: icon(\'name\'); Portal: icon(\'name\'); Sprite: /icons.svg#i-name).');

  const toc = [['farben', 'Farben'], ['typografie', 'Typografie'], ['buttons', 'Buttons'], ['formulare', 'Formulare'], ['status', 'Status'], ['navigation', 'Navigation'], ['listen', 'Listen'], ['daten', 'Kennzahlen'], ['overlays', 'Overlays'], ['flaechen', 'Flächen'], ['icons', 'Icons']];
  const bgs = [...scale('brand'), ...scale('neutral'), ...roles, ...['success', 'warning', 'error', 'info'].flatMap((k) => ['bg', 'border', 'fg', 'solid'].map((p) => `--${k}-${p}`))];
  const style = bgs.map((n) => `.sg-bg${n}{background:var(${n})}`).join('');
  return { style, html: `<a class="skip" href="#sg-main">Zum Inhalt springen</a>
<header class="sg-head"><div class="tv-container sg-head__in">${logoMark(28)}<strong>Telvo Styleguide</strong><span class="tv-badge tv-badge--warning">Nur Vorschau · nicht öffentlich</span><nav class="sg-toc" aria-label="Abschnitte">${toc.map(([i, t]) => `<a class="tv-link" href="#${i}">${t}</a>`).join('')}</nav></div></header>
<main id="sg-main" class="tv-container sg-main"><h1 class="tv-h1">Telvo-Designsystem</h1><p class="tv-lead">Tokens, Komponenten und Zustände. Dokumentation und Verwendungsregeln: <code>docs/design-system.md</code>.</p>${[colors, type, buttons, forms, status, nav, lists, data, overlay, surf, icons].join('')}</main>` };
}

export const styleguideCss = `
.sg-head{position:sticky;top:0;z-index:30;background:color-mix(in srgb,var(--neutral-0) 94%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
.sg-head__in{display:flex;align-items:center;gap:1rem;flex-wrap:wrap;min-height:64px}.sg-toc{display:flex;gap:1.1rem;flex-wrap:wrap;margin-left:auto;font-size:.875rem}
.sg-main{padding-block:3rem 6rem}.sg-sec{padding-top:var(--sp-16);display:grid;gap:var(--sp-6)}.sg-sec>.tv-sechead{margin-bottom:0}
.sg-swatches{display:grid;grid-template-columns:repeat(auto-fill,minmax(7.5rem,1fr));gap:var(--sp-3);margin:0;padding:0;list-style:none}
.sg-sw{display:grid;gap:.35rem;font-size:.7rem}.sg-sw__c{height:3rem;border-radius:var(--r-sm);box-shadow:inset 0 0 0 1px rgba(16,26,23,.1)}.sg-sw code{overflow-wrap:anywhere;color:var(--fg-muted)}
.sg-sems{display:grid;gap:var(--sp-3)}.sg-sem{display:grid;grid-template-columns:repeat(4,1fr);gap:var(--sp-3)}
.sg-demo-wrap{display:grid;gap:var(--sp-2)}.sg-demo{display:flex;flex-wrap:wrap;align-items:center;gap:var(--sp-3);padding:var(--sp-6);border-radius:var(--r-lg);background:var(--bg-subtle)}
.sg-demo.sg-dark{background:var(--bg-inverse);color:var(--fg-on-inverse)}.sg-demo.sg-dark :focus-visible{outline-color:var(--fg-on-inverse)}.sg-demo.sg-dark .tv-btn--ghost{--_fg:var(--fg-on-inverse);--_bgh:rgba(255,255,255,.12)}
.sg-flush{padding:0;overflow:hidden;background:var(--bg)}.sg-flush .tv-nav{width:100%;position:static}.sg-flush .tv-nav__inner{padding-inline:var(--sp-6)}.sg-demo .tv-tabs{flex:1}.sg-word{font-size:1.5rem;letter-spacing:-.04em;color:var(--brand-900)}
.sg-form{max-width:44rem}.sg-narrow{max-width:40rem}.sg-three{--tv-min:15rem}.sg-options{--tv-min:12rem}
.sg-side{width:16rem;background:var(--bg-subtle)}.sg-tabbar{position:static;width:min(24rem,100%);height:3.75rem;border:1px solid var(--border);border-radius:var(--r-md)}
.sg-dlgbox{min-height:15rem;background:var(--neutral-200)}.sg-dlg{position:static;margin:0}
.sg-w67{--tv-value:67%}.sg-w60{width:60%}.sg-w80{width:80%}.sg-h4{height:4rem}
.sg-radii{display:flex;flex-wrap:wrap;gap:var(--sp-4)}.sg-r{display:grid;place-items:center;width:6.5rem;height:4.5rem;background:var(--bg-subtle);border:1px solid var(--border);font-size:.75rem;font-weight:700}
.sg-r-xs{border-radius:var(--r-xs)}.sg-r-sm{border-radius:var(--r-sm)}.sg-r-md{border-radius:var(--r-md)}.sg-r-lg{border-radius:var(--r-lg)}.sg-r-xl{border-radius:var(--r-xl)}.sg-r-pill{border-radius:var(--r-pill)}
.sg-sh-sm{box-shadow:var(--shadow-sm);border-color:transparent;background:var(--neutral-0);border-radius:var(--r-md)}.sg-sh-md{box-shadow:var(--shadow-md);border-color:transparent;background:var(--neutral-0);border-radius:var(--r-md)}.sg-sh-lg{box-shadow:var(--shadow-lg);border-color:transparent;background:var(--neutral-0);border-radius:var(--r-md)}
.sg-icons{display:grid;grid-template-columns:repeat(auto-fill,minmax(6.5rem,1fr));gap:var(--sp-4);margin:0;padding:0;list-style:none}.sg-icons li{display:grid;justify-items:center;gap:.5rem;padding:var(--sp-4) var(--sp-2);border-radius:var(--r-md);background:var(--bg-subtle);color:var(--brand-900);font-size:.7rem}.sg-icons code{color:var(--fg-muted)}
`;
