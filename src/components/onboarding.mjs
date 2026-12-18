import { esc, icon, button } from './ui.mjs';
import '../js/telvo-model.js';

const M = globalThis.TelvoModel;
const STEPS = ['Unternehmen', 'Wissen', 'Persönlichkeit', 'Aufgaben', 'Telefon', 'Abschluss'];
const TASK_ICON = { anliegen: 'doc', fragen: 'users', termine: 'calendar', rueckruf: 'phone' };
const TON_TEXT = { freundlich: 'Warm und zugewandt', sachlich: 'Klar und knapp', locker: 'Persönlich und entspannt' };
const ESK_TEXT = { rueckruf: 'Anliegen notieren, wir rufen zurück', weiterleiten: 'Gespräch weiterleiten', mail: 'Team per E-Mail informieren' };
const NUM_TEXT = { weiterleitung: 'Ihre Nummer wird weitergeleitet', neu: 'Neue Nummer für den Assistenten', unklar: 'Beratung gewünscht' };
const INTEGR_ICON = { kalender: 'calendar', crm: 'users', shop: 'cart', buchhaltung: 'calculator', branchensoftware: 'layers', api: 'code' };

const field = (id, label, { type = 'text', req = false, ac = '', hint = '', ph = '', max = M.LIMITS.short } = {}) =>
  `<div class="f"><label for="${id}">${label}${req ? '' : ' <span class="opt">(optional)</span>'}</label><input id="${id}" name="${id}" type="${type}" maxlength="${max}" ${req ? 'required' : ''} ${ac ? `autocomplete="${ac}"` : ''} ${ph ? `placeholder="${esc(ph)}"` : ''} ${hint ? `aria-describedby="${id}-h"` : ''}>${hint ? `<p class="hint" id="${id}-h">${hint}</p>` : ''}<p class="err" id="${id}-e" hidden></p></div>`;
const area = (id, label, { rows = 4, hint = '', ph = '', req = false, max = M.LIMITS.text } = {}) =>
  `<div class="f"><label for="${id}">${label}${req ? '' : ' <span class="opt">(optional)</span>'}</label><textarea id="${id}" name="${id}" rows="${rows}" maxlength="${max}" ${req ? 'required' : ''} ${ph ? `placeholder="${esc(ph)}"` : ''} ${hint ? `aria-describedby="${id}-h"` : ''}></textarea>${hint ? `<p class="hint" id="${id}-h">${hint}</p>` : ''}<p class="err" id="${id}-e" hidden></p></div>`;

/** Auswahlkarte (natives Radio/Checkbox, per Tastatur bedienbar). */
const pick = ({ type, name, value, title, sub = '', ic = '', checked = false }) =>
  `<label class="pick"><input type="${type}" name="${name}" value="${esc(value)}" ${checked ? 'checked' : ''}><span class="pick__body">${ic ? `<span class="pick__ic">${icon(ic)}</span>` : ''}<span class="pick__t"><strong>${title}</strong>${sub ? `<small>${sub}</small>` : ''}</span></span></label>`;
const group = (legend, id, cards, hint = '') => `<fieldset class="pickgrp" id="${id}"><legend>${legend}</legend>${hint ? `<p class="hint">${hint}</p>` : ''}<div class="pickgrid">${cards}</div><p class="err" id="${id}-e" hidden></p></fieldset>`;

export const wizardPage = (c) => {
  const ob = c.onboarding;
  return `
<main id="main" class="wiz" data-wizard-root data-transport="${esc(ob.transport)}" data-endpoint="${esc(ob.endpoint || '')}" data-email="${esc(c.company.email || '')}" data-max-mb="${ob.maxFileMB}" data-max-files="${ob.maxFiles}" data-max-total-mb="${ob.maxTotalMB}">
  <div class="container wiz__intro">
    <p class="eyebrow">Einrichtung</p>
    <h1 class="h1">Ihren Telefonassistenten einrichten.</h1>
    <ul class="ways" aria-label="Wege zur Einrichtung">
      <li class="way way--on"><label class="way__pick"><input type="radio" name="weg" value="selbst" checked data-way><span class="way__ic">${icon('bolt')}</span><span><strong>Selbst einrichten</strong><small>Sechs Schritte, ca. 10 Minuten</small></span></label><span class="badge badge--ok">Verfügbar</span></li>
      <li class="way way--off" aria-disabled="true"><span class="way__pick"><span class="way__ic">${icon('headset')}</span><span><strong>Mit KI-Berater</strong><small>Er fragt nach und schlägt vor, Sie bestätigen</small></span></span><span class="badge">Geplant</span></li>
      <li class="way"><label class="way__pick"><input type="radio" name="weg" value="telvo" data-way><span class="way__ic">${icon('users')}</span><span><strong>Mit Telvo</strong><small>Sie übergeben, wir richten ein</small></span></label><span class="badge badge--ok">Verfügbar</span></li>
    </ul>
  </div>

  <div class="container wiz__layout">
    <nav class="stepper" aria-label="Fortschritt"><ol data-stepper></ol></nav>

    <form class="wiz__card" data-wizard novalidate autocomplete="on">
      <noscript><p class="note">Für den Einrichtungsassistenten wird JavaScript benötigt.</p></noscript>

      <section class="step" data-step="1" aria-labelledby="s1">
        <h2 class="h3" id="s1" tabindex="-1">Ihr Unternehmen</h2>
        ${group('Branche', 'branche', Object.entries(M.BRANCHEN).map(([id, b]) => pick({ type: 'radio', name: 'branche', value: id, title: b.label, ic: b.icon })).join(''), 'Davon hängen die Vorschläge ab.')}
        <div class="grid2">
          ${field('firma', 'Firmenname', { req: true, ac: 'organization' })}
          ${field('kontakt_name', 'Ansprechpartner', { req: true, ac: 'name' })}
          ${field('kontakt_email', 'E-Mail', { req: true, type: 'email', ac: 'email' })}
          ${field('kontakt_tel', 'Telefon für Rückfragen', { type: 'tel', ac: 'tel' })}
          ${field('website', 'Website', { type: 'url', ac: 'url', ph: 'https://' })}
        </div>
        <div data-only="selbst">${area('adresse', 'Adresse und Einzugsgebiet', { rows: 2 })}</div>
      </section>

      <section class="step" data-step="2" aria-labelledby="s2" hidden data-only="selbst">
        <h2 class="h3" id="s2" tabindex="-1">Ihr Wissen</h2>
        ${area('leistungen', 'Leistungen', { rows: 4, req: true, hint: 'Stichpunkte genügen. Was Sie nicht anbieten, ist genauso wichtig.' })}
        <fieldset class="hours"><legend>Öffnungszeiten</legend>
          ${M.DAYS.map((d, i) => `<div class="hours__row"><label class="opt-check"><input type="checkbox" name="h${i}_on" ${i < 5 ? 'checked' : ''}><span>${d}</span></label>
            <span class="hours__t"><label class="sr-only" for="h${i}_from">${d} von</label><input type="time" id="h${i}_from" name="h${i}_from" value="09:00"> <span aria-hidden="true">–</span> <label class="sr-only" for="h${i}_to">${d} bis</label><input type="time" id="h${i}_to" name="h${i}_to" value="17:00"></span><p class="err" id="h${i}_to-e" hidden></p></div>`).join('')}
        </fieldset>
        <fieldset class="faq-b"><legend>Häufige Fragen</legend>
          <p class="hint">Tippen Sie auf einen Vorschlag und ergänzen Sie die Antwort.</p>
          <div class="faq-b__sugg" data-sugg></div>
          <div data-faq-list></div>
          <button type="button" class="btn btn--secondary btn--sm" data-faq-add><span class="btn__text"><span class="btn__label">Eigene Frage hinzufügen</span></span></button>
        </fieldset>
        <div class="f"><span class="lbl" id="docs-l">Dokumente <span class="opt">(optional)</span></span>
          <div class="drop" data-drop><input type="file" id="docs" multiple accept=".pdf,.txt,.md,.docx,.csv" aria-labelledby="docs-l" aria-describedby="docs-h"><p><strong>Dateien auswählen</strong> oder hierher ziehen</p><p class="hint" id="docs-h">PDF, DOCX, TXT, MD, CSV · max. ${ob.maxFiles} Dateien, je ${ob.maxFileMB} MB</p></div>
          <ul class="files" data-files></ul><p class="err" id="docs-e" hidden></p></div>
      </section>

      <section class="step" data-step="3" aria-labelledby="s3" hidden data-only="selbst">
        <h2 class="h3" id="s3" tabindex="-1">Persönlichkeit</h2>
        ${group('Ton', 'ton', Object.entries(M.TON).map(([id, l], i) => pick({ type: 'radio', name: 'ton', value: id, title: l, sub: TON_TEXT[id], checked: i === 0 })).join(''))}
        ${group('Anrede', 'anrede', pick({ type: 'radio', name: 'anrede', value: 'sie', title: 'Sie', checked: true }) + pick({ type: 'radio', name: 'anrede', value: 'du', title: 'Du' }))}
        ${area('begruessung', 'Begrüßung', { rows: 2, req: true, max: 400, hint: 'Wird vorgeschlagen und passt sich Ihren Angaben an, solange Sie sie nicht ändern.' })}
        <p class="hint">Eine Stimmauswahl gibt es hier noch nicht. Die Stimme legen wir bei der Einrichtung mit Ihnen fest.</p>
        <div class="preview" data-preview-host="short"></div>
      </section>

      <section class="step" data-step="4" aria-labelledby="s4" hidden data-only="selbst">
        <h2 class="h3" id="s4" tabindex="-1">Aufgaben</h2>
        ${group('Was soll der Assistent tun?', 'aufgaben', Object.entries(M.AUFGABEN).map(([id, l]) => pick({ type: 'checkbox', name: 'aufgaben', value: id, title: l, ic: TASK_ICON[id] })).join(''))}
        ${group('Bei Fragen, die er nicht sicher beantworten kann', 'eskal', Object.entries(M.ESKALATION).map(([id, l], i) => pick({ type: 'radio', name: 'eskal', value: id, title: l, sub: ESK_TEXT[id], checked: i === 0 })).join(''))}
        ${field('eskal_ziel', 'Nummer oder E-Mail für Weiterleitung', { hint: 'Nötig bei Weiterleitung oder E-Mail.' })}
        <label class="opt-check opt-check--box"><input type="checkbox" name="aufzeichnung"><span><strong>Gespräche aufzeichnen und transkribieren</strong><small>Standardmäßig aus. Anrufer müssen vorab informiert werden, die Einzelheiten klären wir mit Ihnen.</small></span></label>
      </section>

      <section class="step" data-step="5" aria-labelledby="s5" hidden data-only="selbst">
        <h2 class="h3" id="s5" tabindex="-1">Telefon und Systeme</h2>
        ${group('Rufnummer', 'nummer', Object.entries(M.NUMMER).map(([id], i) => pick({ type: 'radio', name: 'nummer', value: id, title: M.NUMMER[id], sub: NUM_TEXT[id], checked: i === 0 })).join(''))}
        ${field('nummer_wert', 'Ihre bestehende Rufnummer', { type: 'tel' })}
        ${group('Gewünschte Anbindungen', 'integr', Object.entries(M.INTEGR).map(([id, l]) => pick({ type: 'checkbox', name: 'integr', value: id, title: l, ic: INTEGR_ICON[id] })).join(''), 'Das sind Wünsche. Ob die Anbindung bei Ihrer Software möglich ist, klären wir mit Ihnen.')}
        ${field('integr_sonst', 'Andere Software')}
      </section>

      <section class="step" data-step="6" aria-labelledby="s6" hidden>
        <h2 class="h3" id="s6" tabindex="-1" data-final-title>Vorschau und Abschluss</h2>
        <div data-only="telvo">
          ${area('uebergabe_anliegen', 'Was soll der Assistent für Sie übernehmen?', { rows: 3, hint: 'Kurz genügt, wir fragen im Gespräch nach.' })}
          ${field('uebergabe_zeit', 'Wann erreichen wir Sie am besten?')}
        </div>
        <div data-only="selbst"><div class="preview" data-preview-host="full"></div></div>
        <div class="summary" data-summary></div>
        <label class="opt-check opt-check--box"><input type="checkbox" name="consent" required><span>Ich bin einverstanden, dass meine Angaben und Dokumente zur Einrichtung meines Telefonassistenten verarbeitet werden. Siehe <a href="${esc(c.legal.privacyUrl || '/datenschutz.html')}">Datenschutz</a>.</span></label>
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
      <p class="wiz__draft"><span data-draft-note>Ihr Entwurf wird nur in diesem Browser gespeichert.</span> <button type="button" class="linklike" data-reset>Entwurf löschen</button></p>
    </form>
  </div>
</main>`;
};

export const STEP_NAMES = STEPS;
