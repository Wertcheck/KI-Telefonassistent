import { esc, icon, button } from './ui.mjs';

const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const BRANCHEN = ['Handwerk', 'Arztpraxis', 'Kanzlei', 'Immobilien', 'Onlineshop', 'Dienstleister', 'Andere Branche'];
const STEPS = ['Unternehmen', 'Wissen', 'Verhalten', 'Systeme', 'Abschluss'];
const INTEGR = ['Kalender (z. B. Google Calendar, Outlook)', 'CRM (z. B. HubSpot)', 'Shopsystem (z. B. Shopify)', 'Buchhaltung (z. B. Lexoffice, DATEV)', 'Branchensoftware', 'Eigene Schnittstelle (API)'];

const field = (id, label, { type = 'text', req = false, ac = '', hint = '', ph = '' } = {}) =>
  `<div class="f"><label for="${id}">${label}${req ? '' : ' <span class="opt">(optional)</span>'}</label><input id="${id}" name="${id}" type="${type}" ${req ? 'required' : ''} ${ac ? `autocomplete="${ac}"` : ''} ${ph ? `placeholder="${esc(ph)}"` : ''} ${hint ? `aria-describedby="${id}-h"` : ''}>${hint ? `<p class="hint" id="${id}-h">${hint}</p>` : ''}<p class="err" id="${id}-e" hidden></p></div>`;
const area = (id, label, { rows = 4, hint = '', ph = '', req = false } = {}) =>
  `<div class="f"><label for="${id}">${label}${req ? '' : ' <span class="opt">(optional)</span>'}</label><textarea id="${id}" name="${id}" rows="${rows}" ${req ? 'required' : ''} ${ph ? `placeholder="${esc(ph)}"` : ''} ${hint ? `aria-describedby="${id}-h"` : ''}></textarea>${hint ? `<p class="hint" id="${id}-h">${hint}</p>` : ''}<p class="err" id="${id}-e" hidden></p></div>`;
const check = (name, value, label, checked = false) =>
  `<label class="opt-check"><input type="checkbox" name="${name}" value="${esc(value)}" ${checked ? 'checked' : ''}><span>${label}</span></label>`;

export const wizardPage = (c) => {
  const ob = c.onboarding;
  return `
<main id="main" class="wiz" data-wizard-root data-transport="${esc(ob.transport)}" data-endpoint="${esc(ob.endpoint || '')}" data-email="${esc(c.company.email || '')}" data-max-mb="${ob.maxFileMB}" data-max-files="${ob.maxFiles}">
  <div class="container wiz__intro">
    <p class="eyebrow">Selbst einrichten</p>
    <h1 class="h1">Richten Sie Ihren Telefonassistenten selbst ein.</h1>
    <p class="lead">In fünf kurzen Schritten erfassen Sie Ihr Unternehmenswissen. Daraus entsteht ein fertiges Einrichtungspaket mit Konfiguration und Wissensbasis, das wir für Ihren Assistenten verwenden.</p>
    <ul class="wiz__facts">
      <li>${icon('clock')}Etwa 10 Minuten</li>
      <li>${icon('shield')}Ihre Angaben bleiben bis zum Absenden in Ihrem Browser</li>
      <li>${icon('doc')}Dokumente einfach hochladen oder hier erstellen</li>
    </ul>
  </div>

  <div class="container wiz__layout">
    <nav class="stepper" aria-label="Fortschritt">
      <ol>${STEPS.map((t, i) => `<li data-stepper="${i + 1}"><span class="stepper__n" aria-hidden="true">${i + 1}</span><span class="stepper__t">${t}</span></li>`).join('')}</ol>
    </nav>

    <form class="wiz__card" data-wizard novalidate autocomplete="on">
      <noscript><p class="note">Für den Einrichtungsassistenten wird JavaScript benötigt.</p></noscript>

      <section class="step" data-step="1" aria-labelledby="s1">
        <h2 class="h3" id="s1" tabindex="-1">Ihr Unternehmen</h2>
        <p class="step__lead">Diese Angaben nutzt der Assistent, um sich am Telefon richtig vorzustellen.</p>
        <div class="grid2">
          ${field('firma', 'Firmenname', { req: true, ac: 'organization' })}
          <div class="f"><label for="branche">Branche</label><select id="branche" name="branche" required>
            <option value="">Bitte wählen</option>${BRANCHEN.map((b) => `<option>${b}</option>`).join('')}</select><p class="err" id="branche-e" hidden></p></div>
          ${field('kontakt_name', 'Ansprechpartner', { req: true, ac: 'name' })}
          ${field('kontakt_email', 'E-Mail', { req: true, type: 'email', ac: 'email' })}
          ${field('kontakt_tel', 'Telefon für Rückfragen', { type: 'tel', ac: 'tel' })}
          ${field('website', 'Website', { type: 'url', ac: 'url', ph: 'https://' })}
        </div>
        ${area('adresse', 'Adresse und Einzugsgebiet', { rows: 2, hint: 'Der Assistent kann Anrufern Ihren Standort nennen.' })}
      </section>

      <section class="step" data-step="2" aria-labelledby="s2" hidden>
        <h2 class="h3" id="s2" tabindex="-1">Ihr Unternehmenswissen</h2>
        <p class="step__lead">Je genauer Sie hier sind, desto besser antwortet Ihr Assistent. Der Assistent beantwortet nur, was hier steht.</p>
        ${area('leistungen', 'Leistungen und Produkte', { rows: 5, req: true, ph: 'Was bieten Sie an? Was nicht?', hint: 'Stichpunkte reichen. Was Sie nicht anbieten, ist genauso wichtig.' })}
        <fieldset class="hours"><legend>Öffnungszeiten</legend>
          ${DAYS.map((d, i) => `<div class="hours__row"><label class="opt-check"><input type="checkbox" name="h${i}_on" ${i < 5 ? 'checked' : ''}><span>${d}</span></label>
            <span class="hours__t"><label class="sr-only" for="h${i}_from">${d} von</label><input type="time" id="h${i}_from" name="h${i}_from" value="09:00"> <span aria-hidden="true">–</span> <label class="sr-only" for="h${i}_to">${d} bis</label><input type="time" id="h${i}_to" name="h${i}_to" value="17:00"></span></div>`).join('')}
        </fieldset>
        <fieldset class="faq-b"><legend>Häufige Fragen und Antworten</legend>
          <p class="hint">Fügen Sie Fragen hinzu, die Kunden oft stellen. Die Vorschläge unten sind nur Fragen, die Antworten ergänzen Sie.</p>
          <div class="faq-b__sugg" data-sugg aria-label="Vorschläge"></div>
          <div data-faq-list></div>
          <button type="button" class="btn btn--secondary btn--sm" data-faq-add>${icon('doc')}<span class="btn__text"><span class="btn__label">Frage hinzufügen</span></span></button>
        </fieldset>
        <div class="f"><span class="lbl" id="docs-l">Dokumente hochladen <span class="opt">(optional)</span></span>
          <div class="drop" data-drop><input type="file" id="docs" multiple accept=".pdf,.txt,.md,.docx,.csv" aria-labelledby="docs-l" aria-describedby="docs-h"><p><strong>Dateien auswählen</strong> oder hierher ziehen</p><p class="hint" id="docs-h">PDF, DOCX, TXT, MD oder CSV, z. B. Preislisten, Leistungsbeschreibungen, Merkblätter. Bis zu ${ob.maxFiles} Dateien, je ${ob.maxFileMB} MB.</p></div>
          <ul class="files" data-files></ul><p class="err" id="docs-e" hidden></p></div>
      </section>

      <section class="step" data-step="3" aria-labelledby="s3" hidden>
        <h2 class="h3" id="s3" tabindex="-1">So soll sich der Assistent verhalten</h2>
        <p class="step__lead">Legen Sie fest, wie er sich meldet und was er übernimmt.</p>
        ${area('begruessung', 'Begrüßung', { rows: 3, req: true, hint: 'Wird anhand Ihres Firmennamens vorgeschlagen. Sie können sie frei ändern.' })}
        <div class="grid2">
          <div class="f"><label for="ton">Tonalität</label><select id="ton" name="ton"><option>Freundlich und professionell (Sie)</option><option>Sachlich und knapp (Sie)</option><option>Persönlich und locker (Du)</option></select></div>
          <div class="f"><label for="eskal">Bei schwierigen Fragen</label><select id="eskal" name="eskal"><option>Rückruf anbieten und Anliegen notieren</option><option>An eine Nummer weiterleiten</option><option>Nur E-Mail-Benachrichtigung an uns</option></select></div>
        </div>
        ${field('eskal_ziel', 'Weiterleitungsnummer oder E-Mail für Eskalationen', { hint: 'Nur nötig, wenn der Assistent weiterleiten oder benachrichtigen soll.' })}
        <fieldset class="opts"><legend>Aufgaben</legend>
          ${check('aufgaben', 'Anliegen aufnehmen', 'Anliegen aufnehmen und strukturiert weitergeben', true)}
          ${check('aufgaben', 'Fragen beantworten', 'Häufige Fragen beantworten', true)}
          ${check('aufgaben', 'Termine vereinbaren', 'Termine vereinbaren')}
          ${check('aufgaben', 'Rückruf vereinbaren', 'Rückrufe vereinbaren')}
        </fieldset>
        <label class="opt-check opt-check--box"><input type="checkbox" name="aufzeichnung"><span><strong>Gespräche aufzeichnen und transkribieren</strong><small>Standardmäßig aus. Wenn Sie das aktivieren, müssen Anrufer vorab informiert werden. Die Einzelheiten besprechen wir mit Ihnen.</small></span></label>
      </section>

      <section class="step" data-step="4" aria-labelledby="s4" hidden>
        <h2 class="h3" id="s4" tabindex="-1">Rufnummer und Systeme</h2>
        <p class="step__lead">Wie erreichen Anrufer den Assistenten und womit soll er sich verbinden?</p>
        <fieldset class="opts"><legend>Rufnummer</legend>
          <label class="opt-check"><input type="radio" name="nummer" value="Bestehende Nummer weiterleiten" checked><span>Meine bestehende Nummer weiterleiten (Rufumleitung)</span></label>
          <label class="opt-check"><input type="radio" name="nummer" value="Neue Nummer"><span>Eine neue Nummer für den Assistenten</span></label>
          <label class="opt-check"><input type="radio" name="nummer" value="Noch unklar"><span>Noch unklar, bitte beraten Sie mich</span></label>
        </fieldset>
        ${field('nummer_wert', 'Ihre bestehende Rufnummer', { type: 'tel', hint: 'Nur, wenn Sie Ihre Nummer weiterleiten möchten.' })}
        <fieldset class="opts"><legend>Gewünschte Anbindungen</legend>
          <p class="hint">Das sind Wünsche. Ob und wie die Anbindung bei Ihrer Software möglich ist, klären wir mit Ihnen.</p>
          ${INTEGR.map((i) => check('integr', i, i)).join('')}
        </fieldset>
        ${field('integr_sonst', 'Andere Software, die Sie nutzen')}
      </section>

      <section class="step" data-step="5" aria-labelledby="s5" hidden>
        <h2 class="h3" id="s5" tabindex="-1">Prüfen und abschließen</h2>
        <p class="step__lead">Kontrollieren Sie Ihre Angaben. Anschließend erzeugen wir Ihr Einrichtungspaket.</p>
        <div class="summary" data-summary></div>
        <label class="opt-check opt-check--box"><input type="checkbox" name="consent" required><span>Ich bin einverstanden, dass meine Angaben und Dokumente zur Einrichtung meines Telefonassistenten verarbeitet werden. Siehe <a href="${esc(c.legal.privacyUrl || '/datenschutz.html')}">Datenschutz</a>.</span></label>
        <p class="err" id="consent-e" hidden></p>
        <div class="result" data-result hidden></div>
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
