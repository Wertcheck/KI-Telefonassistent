import { esc, icon, button } from './ui.mjs';
import '../js/telvo-model.js';

const M = globalThis.TelvoModel;
const STEPS = ['Unternehmen', 'Wissen', 'Persönlichkeit', 'Aufgaben', 'Telefon', 'Abschluss'];
const TASK_ICON = { anliegen: 'doc', fragen: 'users', termine: 'calendar', rueckruf: 'phone' };
const INTEGR_NOTE = { kalender: 'Termine', crm: 'Kundendaten', shop: 'Bestellungen', buchhaltung: 'Rechnungen', branchensoftware: 'Fachsoftware', api: 'Eigene Systeme' };
export const HOURS_PRESETS = [
  ['mf-9-17', 'Mo–Fr, 09:00–17:00'], ['mf-8-16', 'Mo–Fr, 08:00–16:00'], ['mf-9-18', 'Mo–Fr, 09:00–18:00'],
  ['ms-9-17', 'Mo–Sa, 09:00–17:00'], ['alle-8-20', 'Täglich, 08:00–20:00'], ['custom', 'Individuell'],
];

const field = (id, label, { type = 'text', req = false, ac = '', hint = '', ph = '', max = M.LIMITS.short } = {}) =>
  `<div class="f"><label for="${id}">${label}${req ? '' : ' <span class="opt">optional</span>'}</label><input id="${id}" name="${id}" type="${type}" maxlength="${max}" ${req ? 'required' : ''} ${ac ? `autocomplete="${ac}"` : ''} ${ph ? `placeholder="${esc(ph)}"` : ''} ${hint ? `aria-describedby="${id}-h"` : ''}>${hint ? `<p class="hint" id="${id}-h">${hint}</p>` : ''}<p class="err" id="${id}-e" hidden></p></div>`;
const area = (id, label, { rows = 3, hint = '', req = false, max = M.LIMITS.text } = {}) =>
  `<div class="f"><label for="${id}">${label}${req ? '' : ' <span class="opt">optional</span>'}</label><textarea id="${id}" name="${id}" rows="${rows}" maxlength="${max}" ${req ? 'required' : ''} ${hint ? `aria-describedby="${id}-h"` : ''}></textarea>${hint ? `<p class="hint" id="${id}-h">${hint}</p>` : ''}<p class="err" id="${id}-e" hidden></p></div>`;

/** Kompakte Auswahl (natives Radio/Checkbox, per Tastatur bedienbar). */
const pick = ({ type, name, value, title, ic = '', checked = false }) =>
  `<label class="pick"><input type="${type}" name="${name}" value="${esc(value)}" ${checked ? 'checked' : ''}><span class="pick__body">${ic ? `<span class="pick__ic">${icon(ic)}</span>` : ''}<span class="pick__t">${title}</span></span></label>`;
const group = (legend, id, cards, { cls = '' } = {}) => `<fieldset class="pickgrp ${cls}" id="${id}"><legend>${legend}</legend><div class="pickgrid">${cards}</div><p class="err" id="${id}-e" hidden></p></fieldset>`;
const more = (summary, body, id = '') => `<details class="more" ${id ? `id="${id}"` : ''}><summary><span>${summary}</span>${icon('chevron')}</summary><div class="more__body">${body}</div></details>`;

/** Einklappbarer Hauptbereich mit Live-Wert in der Kopfzeile (Zeiten, Anzahl Fragen/Dokumente). */
const sect = (title, body, { id, val, opt = false }) => `<details class="sect" id="${id}"><summary><span class="sect__t">${title}${opt ? ' <span class="opt">optional</span>' : ''}</span><span class="sect__v" ${val}></span>${icon('chevron')}</summary><div class="sect__b">${body}</div></details>`;

/** Barrierefreie Such-Auswahl (ARIA-Combobox). Die Logik liegt in onboarding.js. */
const combo = ({ id, label, options, multi = false, ph = '', hint = '', none = 'Keine Treffer.' }) =>
  `<div class="f combo" data-combo="${id}" ${multi ? 'data-multi' : ''}>
    <label for="${id}_q" id="${id}_l">${label}</label>
    <div class="combo__box">
      <input id="${id}_q" class="combo__in" type="text" role="combobox" aria-expanded="false" aria-controls="${id}_lb" aria-autocomplete="list" aria-haspopup="listbox" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(ph)}" ${hint ? `aria-describedby="${id}-h"` : ''}>
      <span class="combo__chev" aria-hidden="true">${icon('chevron')}</span>
      <ul class="combo__list" id="${id}_lb" role="listbox" aria-labelledby="${id}_l" ${multi ? 'aria-multiselectable="true"' : ''} hidden>
        ${options.map((o) => `<li role="option" id="${id}_o_${o.value}" data-value="${esc(o.value)}" aria-selected="false"><span class="combo__t">${esc(o.label)}</span>${o.note ? `<small>${esc(o.note)}</small>` : ''}<span class="combo__rec" hidden>Empfohlen</span></li>`).join('')}
      </ul>
      <p class="combo__none" hidden>${none}</p>
    </div>
    ${multi ? `<ul class="wchips" data-chips aria-label="Ausgewählt"></ul>` : ''}
    ${hint ? `<p class="hint" id="${id}-h">${hint}</p>` : ''}<p class="err" id="${id}-e" hidden></p>
  </div>`;

export const wizardPage = (c) => {
  const ob = c.onboarding;
  const brOpts = Object.entries(M.BRANCHEN).map(([value, b]) => ({ value, label: b.label }));
  const intOpts = Object.entries(M.INTEGR).map(([value, label]) => ({ value, label, note: INTEGR_NOTE[value] }));
  return `
<main id="main" class="wiz" data-wizard-root data-transport="${esc(ob.transport)}" data-endpoint="${esc(ob.endpoint || '')}" data-email="${esc(c.company.email || '')}" data-max-mb="${ob.maxFileMB}" data-max-files="${ob.maxFiles}" data-max-total-mb="${ob.maxTotalMB}">
  <div class="wiz__shell">
    <header class="wiz__intro">
      <div>
        <h1 class="wiz__title">Assistent einrichten</h1>
        <p class="wiz__sub">Sechs kurze Schritte. Ihr Entwurf wird automatisch gespeichert.</p>
      </div>
      <img class="wiz__portrait" src="/images/hero-mobile-480.webp" width="96" height="96" alt="" decoding="async">
    </header>
    <fieldset class="ways">
      <legend class="sr-only">Weg der Einrichtung</legend>
      <label class="way way--on"><input type="radio" name="weg" value="selbst" checked data-way><span class="way__ic">${icon('bolt')}</span><span class="way__t"><strong>Selbst einrichten</strong><small>Geführt in sechs Schritten</small></span></label>
      <label class="way"><input type="radio" name="weg" value="telvo" data-way><span class="way__ic">${icon('users')}</span><span class="way__t"><strong>Mit Unterstützung</strong><small>Eckdaten übergeben, Telvo hilft</small></span></label>
    </fieldset>

    <form class="wiz__card" data-wizard novalidate autocomplete="on">
      <noscript><p class="note">Für den Einrichtungsassistenten wird JavaScript benötigt.</p></noscript>
      <nav class="stepper" aria-label="Fortschritt">
        <ol data-stepper></ol>
        <div class="progress"><p class="progress__t" data-progress-t aria-hidden="true"></p><div class="progress__bar" role="progressbar" aria-label="Fortschritt der Einrichtung" aria-valuemin="1" aria-valuemax="6" aria-valuenow="1" data-progress-bar><span></span></div></div>
      </nav>

      <section class="step" data-step="1" aria-labelledby="s1">
        <h2 class="h3" id="s1" tabindex="-1">Ihr Unternehmen</h2>
        <p class="step__lead">Damit der Assistent weiß, für wen er spricht.</p>
        <div class="grid2">
          ${field('firma', 'Firmenname', { req: true, ac: 'organization' })}
          ${combo({ id: 'branche', label: 'Branche', options: brOpts, ph: 'Suchen oder wählen', none: 'Keine Treffer. Wählen Sie „Weitere Branchen“.' })}
          ${field('kontakt_name', 'Ansprechpartner', { req: true, ac: 'name' })}
          ${field('kontakt_email', 'E-Mail', { req: true, type: 'email', ac: 'email' })}
        </div>
        ${more('Weitere Angaben', `<div class="grid2">${field('kontakt_tel', 'Rückrufnummer', { type: 'tel', ac: 'tel' })}${field('website', 'Website', { type: 'url', ac: 'url', ph: 'https://' })}${field('adresse', 'Unternehmensadresse', { ac: 'street-address' })}${field('einzugsgebiet', 'Einzugsgebiet', { ph: 'z. B. Raum Hamburg' })}</div>`, 'more-company')}
      </section>

      <section class="step" data-step="2" aria-labelledby="s2" hidden data-only="selbst">
        <h2 class="h3" id="s2" tabindex="-1">Ihr Wissen</h2>
        <p class="step__lead">Was Anrufer von Ihnen wissen möchten.</p>
        ${area('leistungen', 'Leistungen', { rows: 3, req: true })}
        <div class="wchips wchips--sugg" data-leist-sugg role="group" aria-label="Leistungen per Klick hinzufügen"></div>
        <div class="sects">
        ${sect('Öffnungszeiten', `<div class="f"><label for="h_preset">Vorlage</label>
          <select id="h_preset" name="h_preset">${HOURS_PRESETS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
          ${more('Tage einzeln anpassen', `<div class="hours">${M.DAYS.map((d, i) => `<div class="hours__row"><label class="opt-check"><input type="checkbox" name="h${i}_on" ${i < 5 ? 'checked' : ''}><span>${d.slice(0, 2)}</span></label>
            <span class="hours__t"><label class="sr-only" for="h${i}_from">${d} von</label><input type="time" id="h${i}_from" name="h${i}_from" value="09:00"><span aria-hidden="true">–</span><label class="sr-only" for="h${i}_to">${d} bis</label><input type="time" id="h${i}_to" name="h${i}_to" value="17:00"></span><p class="err" id="h${i}_to-e" hidden></p></div>`).join('')}</div>`, 'more-hours')}`, { id: 'sect-hours', val: 'data-hours-sum' })}
        ${sect('Häufige Fragen', `<fieldset class="faq-b"><legend class="sr-only">Häufige Fragen</legend>
          <div class="wchips wchips--sugg" data-sugg role="group" aria-label="Häufige Fragen per Klick hinzufügen"></div>
          <div class="acc" data-faq-list></div>
          <button type="button" class="btn btn--secondary btn--sm" data-faq-add><span class="btn__text"><span class="btn__label">+ Eigene Frage</span></span></button>
        </fieldset>`, { id: 'sect-faq', val: 'data-faq-count', opt: true })}
        ${sect('Dokumente', `<div class="f"><span class="lbl" id="docs-l">Dateien</span>
          <div class="drop" data-drop><span class="drop__ic">${icon('doc')}</span><input type="file" id="docs" multiple accept=".pdf,.txt,.md,.docx,.csv" aria-labelledby="docs-l" aria-describedby="docs-h"><p><strong>Dateien auswählen</strong> oder hierher ziehen</p><p class="hint" id="docs-h">PDF, DOCX, TXT, MD, CSV · max. ${ob.maxFiles} Dateien, je ${ob.maxFileMB} MB</p></div>
          <ul class="files" data-files></ul><p class="err" id="docs-e" hidden></p></div>`, { id: 'more-docs', val: 'data-doc-count', opt: true })}
        </div>
      </section>

      <section class="step" data-step="3" aria-labelledby="s3" hidden data-only="selbst">
        <h2 class="h3" id="s3" tabindex="-1">Persönlichkeit</h2>
        <p class="step__lead">Wie der Assistent klingt.</p>
        ${group('Ton', 'ton', Object.entries(M.TON).map(([id, l], i) => pick({ type: 'radio', name: 'ton', value: id, title: l, checked: i === 0 })).join(''), { cls: 'pickgrp--seg' })}
        ${group('Anrede', 'anrede', pick({ type: 'radio', name: 'anrede', value: 'sie', title: 'Sie', checked: true }) + pick({ type: 'radio', name: 'anrede', value: 'du', title: 'Du' }), { cls: 'pickgrp--seg' })}
        ${area('begruessung', 'Begrüßung', { rows: 2, req: true, max: 400 })}
        <div class="preview" data-preview-host="short"></div>
      </section>

      <section class="step" data-step="4" aria-labelledby="s4" hidden data-only="selbst">
        <h2 class="h3" id="s4" tabindex="-1">Aufgaben</h2>
        <p class="step__lead">Was der Assistent für Sie tut.</p>
        ${group('Aufgaben', 'aufgaben', Object.entries(M.AUFGABEN).map(([id, l]) => pick({ type: 'checkbox', name: 'aufgaben', value: id, title: l, ic: TASK_ICON[id] })).join(''))}
        <div class="f"><label for="eskal">Wenn er nicht weiterweiß</label>
          <select id="eskal" name="eskal">${Object.entries(M.ESKALATION).map(([id, l]) => `<option value="${id}">${l}</option>`).join('')}</select></div>
        <div data-eskal-ziel hidden>${field('eskal_ziel', 'Ziel', { req: true })}</div>
        <label class="opt-check opt-check--box"><input type="checkbox" name="aufzeichnung"><span><strong>Gespräche aufzeichnen</strong><small>Standardmäßig aus. Anrufer müssen vorab informiert werden.</small></span></label>
      </section>

      <section class="step" data-step="5" aria-labelledby="s5" hidden data-only="selbst">
        <h2 class="h3" id="s5" tabindex="-1">Telefon und Systeme</h2>
        <p class="step__lead">Wie Anrufe zum Assistenten kommen.</p>
        <div class="f"><label for="nummer">Rufnummer</label>
          <select id="nummer" name="nummer">${Object.entries(M.NUMMER).map(([id, l]) => `<option value="${id}">${l}</option>`).join('')}</select></div>
        <div data-nummer-wert>${field('nummer_wert', 'Ihre bestehende Rufnummer', { type: 'tel', req: true, ac: 'tel' })}</div>
        ${combo({ id: 'integr', label: 'Anbindungen (Wünsche)', options: intOpts, multi: true, ph: 'Suchen und hinzufügen', none: 'Keine Treffer. Eigene Software tragen Sie unter „Andere Software“ ein.', hint: 'Noch ist keine Anbindung automatisch freigeschaltet. Die Machbarkeit klären wir mit Ihnen.' })}
        ${more('Andere Software', field('integr_sonst', 'Name der Software'), 'more-sonst')}
      </section>

      <section class="step" data-step="6" aria-labelledby="s6" hidden>
        <h2 class="h3" id="s6" tabindex="-1" data-final-title>Prüfen und abschließen</h2>
        <p class="step__lead">Alles richtig? Mit „Ändern“ springen Sie zum Schritt.</p>
        <div data-only="telvo">
          ${area('uebergabe_anliegen', 'Was soll der Assistent übernehmen?', { rows: 2 })}
          ${field('uebergabe_zeit', 'Wann erreichen wir Sie am besten?')}
        </div>
        <div class="summary" data-summary></div>
        <div data-only="selbst">${more('Gesprächsvorschau', '<div class="preview" data-preview-host="full"></div>', 'more-preview')}</div>
        ${c.preview && !ob.endpoint ? '<p class="wiz__preview" role="note"><strong>Vorschau:</strong> Es werden keine Daten an Telvo übermittelt. Das Einrichtungspaket wird nur lokal in Ihrem Browser erzeugt.</p>' : ''}
        <label class="opt-check opt-check--box"><input type="checkbox" name="consent" required><span>Ich bin einverstanden, dass meine Angaben und Dokumente zur Einrichtung verarbeitet werden. <a href="${esc(c.legal.privacyUrl || '/datenschutz.html')}">Datenschutz</a></span></label>
        <p class="err" id="consent-e" hidden></p>
        <div class="result" data-result hidden role="status"></div>
        <div class="finish" data-finish>
          ${button({ label: 'Einrichtungspaket herunterladen', variant: 'primary', ic: 'doc', attrs: 'data-download' })}
          ${ob.endpoint ? button({ label: 'Direkt an Telvo senden', variant: 'green', ic: 'arrow', attrs: 'data-send' }) : ''}
          ${c.company.email ? button({ label: 'E-Mail an Telvo vorbereiten', variant: 'secondary', ic: 'mail', attrs: 'data-mail' }) : ''}
        </div>
      </section>

      <div class="wiz__nav">
        <button type="button" class="btn btn--secondary" data-back hidden><span class="btn__text"><span class="btn__label">Zurück</span></span></button>
        <button type="button" class="btn btn--primary" data-next><span class="btn__text"><span class="btn__label">Weiter</span></span></button>
      </div>
      <p class="wiz__draft"><span data-draft-note>Entwurf nur in diesem Browser gespeichert.</span> <button type="button" class="linklike" data-reset>Löschen</button></p>
    </form>
  </div>
</main>`;
};

export const STEP_NAMES = STEPS;
