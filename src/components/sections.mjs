import { LOGOS } from './logos.mjs';
import { esc, icon, logo, button, picture, sectionHead, demoCall, demoListen, startCta, loginHref, hasPortal, minMonthly, signupHref } from './ui.mjs';

const wave = (n = 34, cls = '') =>
  `<span class="wave ${cls}" aria-hidden="true">${Array.from({ length: n }, (_, i) => {
    const h = 18 + Math.round(Math.abs(Math.sin(i * 0.55) * Math.cos(i * 0.21)) * 82);
    return `<i style="--h:${h}%;--d:${(i % 7) * 0.12}s"></i>`;
  }).join('')}</span>`;

/* 1 – Header */
export const header = (c) => `
<header class="site-header" data-header>
  <div class="container header__inner">
    ${logo()}
    <nav class="nav" aria-label="Hauptnavigation">
      <ul>
        <li><a href="/#produkt">Produkt</a></li>
        <li><a href="/#branchen">Branchen</a></li>
        <li><a href="/#preise">Preise</a></li>
        <li><a href="/#demo">Beispielgespräche</a></li>
        <li><a href="/#so-funktionierts">So starten Sie</a></li>
        <li><a href="/#faq">FAQ</a></li>
      </ul>
    </nav>
    <div class="header__actions">
      ${loginHref(c) ? `<a class="nav__login" href="${esc(loginHref(c))}">Anmelden</a>` : ''}
      ${button({ label: hasPortal(c) ? 'Konto erstellen' : 'Jetzt einrichten', href: startCta(c).href, variant: 'primary', className: 'btn--sm header__cta' })}
      <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="mobile-nav" data-menu-toggle>
        <span class="sr-only">Menü öffnen</span>${icon('menu', 'i-open')}${icon('close', 'i-close')}
      </button>
    </div>
  </div>
  <div class="mobile-nav" id="mobile-nav" hidden data-mobile-nav>
    <nav aria-label="Mobile Navigation">
      <ul>
        <li><a href="/#produkt">Produkt</a></li>
        <li><a href="/#branchen">Branchen</a></li>
        <li><a href="/#preise">Preise</a></li>
        <li><a href="/#demo">Beispielgespräche</a></li>
        <li><a href="/#so-funktionierts">So starten Sie</a></li>
        <li><a href="/#faq">FAQ</a></li>
        ${loginHref(c) ? `<li><a href="${esc(loginHref(c))}">Anmelden</a></li>` : ''}
      </ul>
      ${button({ label: hasPortal(c) ? 'Konto erstellen' : 'Jetzt selbst einrichten', href: startCta(c).href, variant: 'primary', className: 'btn--block' })}
    </nav>
  </div>
</header>`;

/* 2 – Hero (mobile first): Kennzeichnung, zweifarbige H1, drei Nutzenpunkte, zwei CTAs, teilweise sichtbares Smartphone mit kompaktem Beispielanruf-Player */
const halfWave = (n, flip = false) => `<span class="wave phone__wave${flip ? ' phone__wave--r' : ''}" aria-hidden="true">${Array.from({ length: n }, (_, i) => {
  const k = flip ? n - 1 - i : i;   // zur Mitte hin höher
  const h = 16 + Math.round(Math.abs(Math.sin(k * 0.9 + 0.6) * Math.cos(k * 0.35)) * 62 + (k / n) * 22);
  return `<i style="--h:${Math.min(100, h)}%;--d:${(i % 6) * 0.13}s"></i>`;
}).join('')}</span>`;

export const hero = (c) => {
  /* Hero nutzt dieselben Daten wie die Demo-Sektion: Transkript + Zeitmarken der Aufnahme (e.script/e.times, aus dem Manifest); ohne Aufnahme das Skript. */
  const ex = (c.demo.examples || []).map((e) => ({ id: e.id, label: e.label, turns: e.script || e.turns, times: e.times || null, duration: e.duration || null, audioUrl: e.audioUrl || c.demo.audioUrl || null }));
  const first = ex[0];
  const cta = startCta(c);
  return `
<section class="hero hero--demo" id="top" aria-labelledby="hero-title">
  <div class="container hero__grid">
    <div class="hero__copy">
      <p class="hero__badge">Telvo KI-Telefonassistent</p>
      <h1 id="hero-title" class="h1 hero__title"><span class="hero__t1">KI-Telefonassistent</span> <em>für Ihr Unternehmen.</em></h1>
      <ul class="bullets hero__checks">
        <li>${icon('check')}<span>Nimmt Anrufe an, auch außerhalb der Geschäftszeiten.</span></li>
        <li>${icon('check')}<span>Beantwortet Fragen mit Ihrem Wissen, sonst gibt es einen Rückruf.</span></li>
        <li>${icon('check')}<span>Erfasst Anliegen und Terminwünsche für Ihr Team.</span></li>
      </ul>
      <div class="hero__cta">
        ${button({ label: cta.label === 'Konto erstellen' ? cta.label : 'Jetzt selbst einrichten', href: cta.href, variant: 'primary', className: 'hero__cta-main' })}
        ${button({ label: 'Jetzt Anruf erhalten', variant: 'secondary', type: 'button', attrs: 'data-open-callback' })}
      </div>
    </div>
    <div class="hero__visual">
      <div class="phone-crop">
      <div class="phone" data-phone data-examples="${esc(JSON.stringify(ex))}" role="group" aria-label="Telvo-Beispielanruf: Player auf dem Smartphone">
        <div class="phone__screen">
          <span class="phone__island" aria-hidden="true"></span>
          <p class="phone__top"><span class="phone__who"><strong>Telvo</strong> <small>Beispielanruf · <span data-ph-scn>${esc(first?.label || '')}</span></small></span><span class="phone__state" data-ph-state><i></i><span data-ph-state-t>Bereit</span></span></p>
          <div class="phone__player">
            ${halfWave(13)}
            <button type="button" class="phone__play" data-ph-play aria-label="Beispielgespräch abspielen"><span class="i-play">${icon('play')}</span><span class="i-pause">${icon('pause')}</span></button>
            ${halfWave(13, true)}
          </div>
          <div class="phone__ctrl">
            <b class="phone__time" data-ph-time aria-label="Dauer">00:00</b>
            <label class="phone__seek"><span class="sr-only">Position im Beispielgespräch</span><input type="range" min="0" max="1000" value="0" step="1" data-ph-seek></label>
            <label class="phone__vol"><span class="sr-only">Lautstärke</span>${icon('volume')}<input type="range" min="0" max="100" value="100" data-ph-vol></label>
          </div>
          <div class="phone__scn" role="group" aria-label="Branche des Beispielgesprächs">
            ${ex.map((e, i) => `<button type="button" data-ph-pick="${i}" aria-pressed="${i === 0}">${esc(e.label)}</button>`).join('')}
          </div>
          <p class="phone__note" role="status" aria-live="polite" data-ph-note></p>
          <details class="phone__tx" data-ph-tx>
            <summary>Gespräch mitlesen</summary>
            <ol class="phone__chat" data-ph-chat tabindex="-1" aria-label="Gesprächsverlauf"></ol>
          </details>
        </div>
      </div>
      </div>
    </div>
  </div>
</section>`;
};

/* 3 – Branchen-Leiste */
const INDUSTRIES = [
  { id: 'handwerk', name: 'Handwerk', icon: 'hammer', text: 'Auf der Baustelle kein Anruf verpasst: Anfragen, Dringlichkeit und Adresse erfasst, Rückruf angekündigt.' },
  { id: 'praxen', name: 'Arztpraxen', strip: 'Praxen', icon: 'pulse', text: 'Terminwünsche und häufige Fragen am Telefon aufgenommen – die Praxis bestätigt. Keine medizinische Beratung.' },
  { id: 'kanzleien', name: 'Kanzleien', icon: 'scale', text: 'Erstanfragen mit Anliegen und Frist erfasst. Der Assistent gibt keine Rechtsberatung.' },
  { id: 'immobilien', name: 'Immobilien', icon: 'home', text: 'Besichtigungswünsche und Interessentendaten aufgenommen, Ihr Team bestätigt den Termin.' },
  { id: 'onlineshops', name: 'Onlineshops', icon: 'cart', text: 'Fragen zu Bestellung und Lieferung aufgenommen und an den Kundenservice übergeben.' },
  { id: 'dienstleister', name: 'Dienstleister', icon: 'briefcase', text: 'Anliegen und Terminwünsche rund um die Uhr erfasst, strukturiert weitergegeben.' },
];
const STRIP = ['handwerk', 'praxen', 'immobilien', 'kanzleien', 'onlineshops', 'dienstleister'];

export const industryStrip = () => `
<section class="strip" aria-label="Einsatzbereiche">
  <div class="container"><ul>
    ${STRIP.map((id) => { const i = INDUSTRIES.find((x) => x.id === id); return `<li><a href="/#branche-${id}">${icon(i.icon)}<span>${i.strip || i.name}</span></a></li>`; }).join('')}
  </ul></div>
</section>`;


/* 3a – Vertrauen: nur Aussagen, die dem Produktverhalten bzw. der Konfiguration entsprechen (keine Kundenzahlen/Logos/Bewertungen) */
export const trust = () => `
<section class="section trust" aria-labelledby="trust-title">
  <div class="container">
    <h2 id="trust-title" class="h2">Klare Regeln am Telefon.</h2>
    <ul class="trust__grid">
      <li>${icon('headset')}<h3 class="h4">Als KI erkennbar</h3><p>In den Beispielgesprächen meldet sich der Assistent ausdrücklich als digitaler Assistent. Anrufer wissen, mit wem sie sprechen.</p></li>
      <li>${icon('shield')}<h3 class="h4">Keine Aufzeichnung als Standard</h3><p>Gespräche werden standardmäßig nicht aufgezeichnet. Datenverarbeitung nach DSGVO, Details in der Datenschutzerklärung.</p></li>
      <li>${icon('info')}<h3 class="h4">Rückruf statt Raten</h3><p>Weiß der Assistent etwas nicht sicher, nimmt er das Anliegen auf und veranlasst je nach Einrichtung einen Rückruf.</p></li>
      <li>${icon('check')}<h3 class="h4">Sie behalten die Kontrolle</h3><p>Wissen, Ton und Aufgaben legen Sie fest. Vor dem Livegang testen Sie den Assistenten.</p></li>
    </ul>
  </div>
</section>`;

/* 3 – Einrichtungswege */
export const ways = () => `
<section class="section ways-sec" id="wege" aria-labelledby="ways-title">
  <div class="container">
    <h2 id="ways-title" class="h2">So richten Sie ein.</h2>
    <ul class="routes">
      <li class="route route--main">
        <span class="roundicon roundicon--sm">${icon('bolt')}</span>
        <h3 class="h4">Selbst einrichten</h3>
        <ul class="ticks"><li>Geführter Wizard in sechs kurzen Schritten</li><li>Wissen, Persönlichkeit und Aufgaben festlegen</li><li>Konfiguration vor dem Abschluss prüfen</li></ul>
        ${button({ label: 'Jetzt selbst einrichten', href: '/einrichtung.html', variant: 'primary', ic: 'arrow', className: 'btn--block' })}
      </li>
      <li class="route">
        <span class="roundicon roundicon--sm">${icon('users')}</span>
        <h3 class="h4">Einrichtung mit Unterstützung</h3>
        <ul class="ticks"><li>Eckdaten in zwei kurzen Schritten übergeben</li><li>Telvo unterstützt bei Wissensbasis und Einstellungen</li><li>Auf Wunsch mit persönlichem Ansprechpartner</li></ul>
        ${button({ label: 'Mit Unterstützung starten', href: '/einrichtung.html?weg=telvo', variant: 'secondary', ic: 'arrow', className: 'btn--block' })}
      </li>
    </ul>
  </div>
</section>`;

/* 3b – Nach dem Gespräch (Konzept, noch nicht verfügbar) */
export const followup = () => `
<section class="section followup" id="nachbearbeitung" aria-labelledby="fu-title">
  <div class="container">
    <p class="eyebrow">In Entwicklung · noch nicht verfügbar</p>
    <h2 id="fu-title" class="h2">Künftig: Nach dem Anruf geht es weiter.</h2>
    <ol class="flow">
      <li><span class="flow__n">1</span><strong>Anruf</strong><small>Anliegen und Angaben im Gespräch erfasst</small></li>
      <li><span class="flow__n">2</span><strong>Rückfrage</strong><small>Nur fehlende Angaben werden erfragt</small></li>
      <li><span class="flow__n">3</span><strong>WhatsApp oder E-Mail</strong><small>Vorausgefülltes Formular zur Bestätigung</small></li>
      <li><span class="flow__n">4</span><strong>Übergabe</strong><small>Vollständige Daten beim Betrieb</small></li>
    </ol>
    <p class="followup__note">Geplant: Ablauf, Fragen und Kanal legen Sie selbst fest, Branchenvorlagen sind nur der Startpunkt.</p>
  </div>
</section>`;

/* 4 – Funktionen */
const FEATURES = [
  { icon: 'phone', t: 'Anrufe annehmen', d: ['Freundlich, rund um die Uhr', 'Anliegen strukturiert erfasst'] },
  { icon: 'calendar', t: 'Termine vereinbaren', d: ['Wünsche aufnehmen', 'Mit Kalender-Anbindung: freie Zeiten'] },
  { icon: 'doc', t: 'Fragen beantworten', d: ['Auf Basis Ihres Wissens', 'Bei Unsicherheit: Rückruf'] },
  { icon: 'puzzle', t: 'Systeme verbinden', d: ['Kalender, CRM, Shop', 'Machbarkeit klären wir vorab'] },
];
export const features = () => `
<section class="section features" id="produkt" aria-labelledby="features-title">
  <div class="container">
    <h2 id="features-title" class="sr-only">Funktionen</h2>
    <ul class="features__grid">
      ${FEATURES.map((f) => `<li class="feature"><span class="roundicon">${icon(f.icon)}</span><h3 class="h4">${f.t}</h3><ul class="ticks">${f.d.map((x) => `<li>${x}</li>`).join('')}</ul></li>`).join('')}
    </ul>
  </div>
</section>`;

/* 5 – Branchen */
export const industries = (c) => `
<section class="section section--sand" id="branchen" aria-labelledby="ind-title">
  <div class="container">
    <div class="split-head">
      ${sectionHead({ eyebrow: 'Für viele Branchen – sofort einsetzbar', title: 'Ein Assistent.<br>Viele Möglichkeiten.', id: 'ind-title' })}

    </div>
    <ul class="cards">
      ${INDUSTRIES.map((i) => `
      <li class="card" id="branche-${i.id}">
        <a class="card__link" href="/#branche-${i.id}" data-open-contact="${i.id}" aria-label="${i.name}: mehr erfahren">
          <div class="card__media">${picture(c.images.industries[i.id], { phIcon: i.icon, sizes: '(min-width:1024px) 30vw, 90vw' })}</div>
          <div class="card__body">
            <h3 class="h4">${i.name}</h3>
            <p>${i.text}</p>
            <span class="card__more">Mehr erfahren ${icon('arrow')}</span>
          </div>
        </a>
      </li>`).join('')}
    </ul>
  </div>
</section>`;

/* Ergebnis eines Beispielgesprächs: was Telvo für den Betrieb festhält (Beispieldaten) */
const result = (r) => `<aside class="result" aria-label="Von Telvo erfasst"><h3 class="result__t">${esc(r.titel)}</h3><dl class="result__l">${r.felder.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl><p class="result__n">${icon('check')} ${esc(r.naechster)}</p></aside>`;

/* 6 – Live-Demo */
export const demo = (c) => {
  const ex = c.demo.examples || [];
  const audio = ex.some((e) => e.audioUrl);
  const meta = ex.map((e) => ({ audioUrl: e.audioUrl || null, duration: e.duration || null, label: e.label, peaks: e.peaks || null, times: e.times || null }));
  const mmss = (n) => (n ? `${Math.floor(n / 60)}:${String(Math.round(n % 60)).padStart(2, '0')}` : '0:00');
  return `
<section class="demo" id="demo" aria-labelledby="demo-title" data-demo data-examples-meta="${esc(JSON.stringify(meta))}">
  <div class="container demo__grid">
    <div class="demo__copy">
      <p class="eyebrow">Live erleben</p>
      <h2 id="demo-title" class="h2">Testen Sie Telvo selbst.</h2>
      <ul class="ticks ticks--lg"><li>Fünf Branchen zur Auswahl</li><li>Gespräch anhören und mitlesen</li><li>Telefon-Demo selbst anrufen</li></ul>
      <div class="stack">${demoCall(c, { variant: 'primary' })}${demoListen(c, { variant: 'secondary' })}</div>
      <p class="demo__status" role="status" aria-live="polite" data-demo-status>${audio ? '' : 'Die Aufnahme wird noch bereitgestellt.'}</p>
      ${c.demo.transcript ? `<details class="transcript"><summary>Transkript anzeigen</summary><p>${esc(c.demo.transcript)}</p></details>` : ''}
    </div>
    <div class="chatcard" aria-label="Beispielgespräch">
      <header class="chatcard__head">
        <span class="avatar avatar--ki" aria-hidden="true">${icon('headset')}</span>
        <div class="chatcard__who"><strong>Telvo</strong><span data-demo-state>${audio ? 'Bereit' : 'Beispielansicht'}</span></div>
        <button type="button" class="round" data-demo-play ${audio ? '' : 'data-unavailable'} aria-label="Beispielgespräch abspielen">${icon('volume')}</button>
      </header>
      <div class="chatcard__wave player" data-player><div class="player__wave" data-demo-wave aria-hidden="true"></div>
        <span class="player__time" data-demo-time aria-hidden="true">0:00</span>
        <input type="range" class="player__seek" min="0" max="100" step="1" value="0" data-demo-seek aria-label="Position im Beispielgespräch" aria-valuetext="0:00 von ${mmss(ex[0]?.duration)}" ${audio ? '' : 'disabled'}>
        <span class="player__dur" data-demo-dur aria-hidden="true">${mmss(ex[0]?.duration)}</span>
      </div>
      <div class="examples__tabs" role="tablist" aria-label="Beispielgespräche">
        ${ex.map((e, i) => `<button type="button" role="tab" id="ex-t-${i}" aria-selected="${i === 0}" aria-controls="ex-p-${i}" data-ex-tab="${i}" tabindex="${i === 0 ? 0 : -1}">${esc(e.label)}</button>`).join('')}
      </div>
      ${ex.map((e, i) => `<div role="tabpanel" id="ex-p-${i}" aria-labelledby="ex-t-${i}" ${i ? 'hidden' : ''}><ol class="examples__chat" tabindex="0" aria-label="Gesprächsverlauf ${esc(e.label)}">${(e.script || e.turns).map(([w, t]) => `<li class="bub bub--${w === 'ki' ? 'ki' : 'an'}"><span class="avatar avatar--${w === 'ki' ? 'ki' : 'an'}" aria-hidden="true">${icon(w === 'ki' ? 'headset' : 'users')}</span><span class="bub__t"><span class="sr-only">${w === 'ki' ? 'Assistent' : 'Anrufer'}: </span>${esc(t)}</span></li>`).join('')}</ol>${e.ergebnis ? result(e.ergebnis) : ''}</div>`).join('')}
      <footer class="chatcard__foot">
        <span class="badge">${audio ? 'Beispielgespräch' : 'Beispiel-Skript'}</span><span>${audio ? 'Inszeniertes Beispielgespräch mit KI-Stimmen: gestellte Situation, keine echten Personen' : 'Kein aufgezeichnetes Gespräch'}</span>
      </footer>
    </div>
  </div>
</section>`;
};

/* 7 – So starten Sie: nur Schritte, die es gibt, als „Verfügbar“; der Rest ehrlich markiert */
export const how = (c) => {
  const portal = hasPortal(c);
  const STEPS = [
    ['01', 'Einrichtungs-Wizard', 'Branche, Wissen, Ton und Aufgaben in sechs kurzen Schritten festlegen; Gespräch aus Ihren Angaben als Vorschau prüfen.', 'ok', 'Verfügbar'],
    ['02', 'Einrichtungspaket senden', 'Ihre Angaben gehen als Paket an Telvo. Telvo richtet den Assistenten für Sie ein und meldet sich bei Rückfragen.', 'ok', 'Verfügbar'],
    ['03', 'Kundenkonto & Portal', portal ? 'Konto erstellen und Ihre Konfiguration im Kundenportal ansehen und anpassen.' : 'Konto, Anmeldung und Konfiguration im Portal. Bis dahin läuft alles über den Wizard und persönlichen Kontakt.', portal ? 'ok' : 'soon', portal ? 'Verfügbar' : 'In Vorbereitung'],
    ['04', 'Testen', 'Sie prüfen den eingerichteten Assistenten, bevor er echte Anrufe annimmt. Termin und Ablauf stimmen wir persönlich ab.', 'ask', 'Auf Anfrage'],
    ['05', 'Aktivierung', 'Nach Ihrer Freigabe schalten wir Rufumleitung bzw. Anbindung scharf. Was bei Ihrer Telefonanlage möglich ist, klären wir vorab.', 'ask', 'Auf Anfrage'],
  ];
  return `
<section class="section how" id="so-funktionierts" aria-labelledby="how-title">
  <div class="container how__grid">
    <div>
      ${sectionHead({ eyebrow: 'So starten Sie', title: 'Vom Wizard zum aktiven Assistenten.', id: 'how-title' })}
      <ol class="steps steps--list">
        ${STEPS.map(([n, t, d, st, lab]) => `<li><span class="steps__n">${n}</span><h3 class="h4">${t} <span class="chip chip--${st}">${lab}</span></h3><p>${d}</p></li>`).join('')}
      </ol>
      <div class="how__cta">${button({ label: startCta(c).label, href: startCta(c).href, variant: 'primary', ic: 'arrow' })}</div>
    </div>
    <figure class="how__img">${picture(c.images.howto, { sizes: '(min-width:1024px) 34vw, 90vw' })}</figure>
  </div>
</section>`;
};

/* 8 – Preise */
export const pricing = (c) => {
  const p = c.pricing;
  const toggle = p.annual
    ? `<div class="toggle" role="group" aria-label="Abrechnungszeitraum"><button type="button" class="is-on" aria-pressed="true" data-billing="monthly">Monatlich</button><button type="button" aria-pressed="false" data-billing="annual">Jährlich <small>${esc(p.annual.hint || '')}</small></button></div>`
    : '';
  return `
<section class="section section--sand" id="preise" aria-labelledby="price-title">
  <div class="container">
    <div class="split-head">
      ${sectionHead({ eyebrow: 'Einfach. Transparent. Planbar.', title: 'Unsere Pakete.', id: 'price-title' })}
      <p class="lead">Monatlicher Paketpreis plus einmalige Einrichtung. Zusatzkosten nennen wir vorab.</p>
    </div>
    ${toggle}
    <ul class="plans">
      ${p.plans.map((pl) => `
      <li class="plan ${pl.featured ? 'plan--featured' : ''}">
        ${pl.badge ? `<span class="plan__badge">${pl.badge}</span>` : ''}
        <div class="plan__head"><span class="roundicon roundicon--sm">${icon(pl.icon)}</span><div><h3 class="h4">${pl.name}</h3><p>${pl.tagline}</p></div></div>
        <p class="plan__price">${pl.from ? '<span class="plan__from">ab</span> ' : ''}<strong data-price-monthly="${pl.monthly}"${p.annual?.prices?.[pl.id] ? ` data-price-annual="${p.annual.prices[pl.id]}"` : ''}>${pl.monthly}</strong> ${p.currency} <span class="plan__per">/ Monat</span></p>
        <p class="plan__setup"><span>Einrichtung</span> ${pl.setup}</p>
        <p class="plan__limit">${icon('clock')}${pl.limit}</p>
        <ul class="plan__features">${pl.features.map((f) => `<li>${icon('arrow')}${f}</li>`).join('')}</ul>
        ${hasPortal(c) && pl.id !== 'enterprise'
          ? button({ label: pl.name + ' starten', href: signupHref(c, '?plan=' + pl.id), variant: pl.featured ? 'primary' : 'secondary', ic: null, className: 'btn--block' })
          : button({ label: pl.cta, variant: pl.featured ? 'primary' : 'secondary', ic: null, attrs: `data-open-contact="${pl.id}"`, className: 'btn--block' })}
      </li>`).join('')}
    </ul>
    <div class="pricing-explain">
      <h3 class="h4">Was Sie zahlen – und was nicht enthalten ist</h3>
      <dl>
        <div><dt>Monatlicher Paketpreis</dt><dd>Laufende Nutzung im jeweiligen Paket, inklusive des genannten Gesprächsvolumens.</dd></div>
        <div><dt>Einrichtung</dt><dd>Einmalig, für Konfiguration und Inbetriebnahme Ihres Assistenten.</dd></div>
        <div><dt>Zusatzkosten</dt><dd>Telefonie- und KI-Nutzung über das Inklusivvolumen hinaus sowie Kosten für Drittsysteme. Was bei Ihrem Anrufvolumen anfällt, nennen wir Ihnen vorab im Angebot.</dd></div>
        <div><dt>Steuern</dt><dd>Alle Preise netto zzgl. gesetzlicher USt., sofern nicht anders angegeben.</dd></div>
        ${p.contractNote ? `<div><dt>Laufzeit &amp; Kündigung</dt><dd>${esc(p.contractNote)}</dd></div>` : ''}
      </dl>
    </div>
    <p class="note">${icon('shield')}<span>${esc(p.extraCostsNote)}</span></p>
  </div>
</section>`;
};

/* 9 – Integrationen */
export const integrations = (c) => {
  const v = c.integrations.verified;
  return `
<section class="section integ" id="integrationen" aria-labelledby="integ-title">
  <div class="container">
    <div class="split-head">
      ${sectionHead({ eyebrow: 'Nahtlose Integration', title: 'Passt zu Ihren bestehenden Systemen.', id: 'integ-title' })}
      <p class="lead">Telvo wird auf die Systeme abgestimmt, die Ihr Unternehmen verwendet.</p>
    </div>
    <ul class="integ__board">
      ${c.integrations.categories.map((k) => `
      <li class="integ__cell"><h3 class="integ__name"><span class="integ__ic">${icon(k.icon)}</span>${k.name}</h3>
        <ul class="logos">${k.examples.map((e) => `<li class="logopill${v.includes(e) ? ' logopill--ok' : ''}">${LOGOS[e] ? `<svg class="logopill__mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${LOGOS[e]}"/></svg>` : ''}<span>${e}</span></li>`).join('')}</ul></li>`).join('')}
    </ul>
    <p class="note note--plain">${icon('puzzle')}<span><strong>Mögliche Integrationsziele.</strong> ${v.length ? `Bereits getestet: ${v.join(', ')}. ` : ''}Die genannten Anbieter sind Beispiele für Systeme, mit denen Telvo verbunden werden kann – sie sind keine vorab fertigen Standard-Schnittstellen. Was für Ihr System machbar ist, klären wir im Erstgespräch.</span></p>
  </div>
</section>`;
};

/* 10 – FAQ */
export const FAQ = [
  ['Wie funktioniert ein KI-Telefonassistent?', 'Ein eingehender Anruf wird vom Assistenten angenommen. Er versteht das Anliegen, beantwortet Fragen anhand des hinterlegten Unternehmenswissens, vereinbart auf Wunsch Termine und erfasst alle wichtigen Angaben strukturiert für Ihr Team.'],
  ['Brauche ich einen Onlineshop?', 'Nein. Telvo ist unabhängig von einem Onlineshop einsetzbar – etwa für Handwerksbetriebe, Praxen, Kanzleien oder Dienstleister. Shopsysteme sind nur eine von mehreren möglichen Anbindungen.'],
  ['Kann Telvo meine bestehende Telefonnummer verwenden?', 'Das hängt von Ihrem Telefonanbieter und Ihrer Telefonanlage ab, etwa über eine Rufumleitung oder Anbindung. Wir prüfen im Erstgespräch gemeinsam, welche Lösung für Sie passt.'],
  ['Kann der Assistent Termine vereinbaren?', 'Ja. Terminprozesse sind Teil des Pakets Business. Auf freie Zeiten greift der Assistent zu, wenn Ihr Kalender angebunden ist; andernfalls nimmt er Terminwünsche auf und leitet sie an Sie weiter.'],
  ['Kann Telvo mit meiner Software verbunden werden?', 'Telvo kann mit geeigneten Kalendern, CRM-Systemen und weiteren Anwendungen verbunden werden. Ob und wie das bei Ihrer Software möglich ist, klären wir vorab im Gespräch.'],
  ['Was passiert bei schwierigen Fragen?', 'Kann der Assistent eine Frage nicht sicher beantworten, erfindet er keine Antwort. Stattdessen nimmt er das Anliegen auf und sorgt – je nach Einrichtung – für einen Rückruf oder die Weiterleitung an Sie.'],
  ['Funktioniert Telvo auch außerhalb der Geschäftszeiten?', 'Ja, der Assistent kann rund um die Uhr Anrufe annehmen. Welche Zeiten gelten und wie außerhalb der Geschäftszeiten verfahren wird, legen Sie bei der Einrichtung fest.'],
  ['Wie lange dauert die Einrichtung?', 'Das hängt vom Umfang der Gesprächsabläufe und der gewünschten Integrationen ab. Im Erstgespräch nennen wir Ihnen einen konkreten Zeitplan.'],
  ['Was kostet Telvo?', 'Die Pakete beginnen bei {{min}} € pro Monat, hinzu kommt eine einmalige Einrichtung (Details in der Preisübersicht). Alle Preise sind netto. Telefonie- und KI-Nutzung über das Inklusivvolumen sowie Drittsysteme können zusätzlich anfallen – das nennen wir vorab im Angebot.'],
  ['Welche laufenden Kosten entstehen?', 'Es fällt die monatliche Paketgebühr an. Darüber hinaus können Telefonie- und KI-Nutzungskosten oberhalb des Inklusivvolumens entstehen. Was bei Ihnen zu erwarten ist, nennen wir transparent vorab im Angebot.'],
  ['Wissen Anrufer, dass sie mit einer KI sprechen?', 'In den Beispielgesprächen meldet sich der Assistent ausdrücklich als digitaler Assistent. Die Begrüßung legen Sie bei der Einrichtung fest; wir empfehlen, die KI klar zu kennzeichnen. Welche Hinweispflichten für Ihren Einsatz gelten, sollten Sie rechtlich prüfen lassen.'],
  ['Werden Gespräche aufgezeichnet?', 'Standardmäßig nicht. Eine Aufzeichnung ist keine Voreinstellung. Würde sie eingerichtet, wäre dafür ein Hinweis an die Anrufer und eine rechtliche Grundlage erforderlich.'],
  ['Wie leite ich meine Rufnummer auf Telvo um?', 'Über eine Rufumleitung bei Ihrem Telefonanbieter oder Ihrer Telefonanlage, zum Beispiel bei Besetzt, bei Nichtmelden oder außerhalb der Geschäftszeiten. Ihre Nummer bleibt bei Ihnen. Die Umleitung schalten Sie erst nach dem Test frei.'],
  ['Wie starte ich?', 'Über den Einrichtungs-Wizard: Eckdaten eingeben, Vorschau prüfen und das Einrichtungspaket an Telvo senden. Wer Unterstützung möchte, übergibt nur die Eckdaten. Das Kundenportal mit Konto ist in Vorbereitung.'],
  ['Wie werden Gesprächsdaten verarbeitet?', 'Gesprächsdaten werden nur zum Zweck der vereinbarten Leistung und nach den Vorgaben der DSGVO verarbeitet. Details zu Speicherdauer, Dienstleistern und Auftragsverarbeitung finden Sie in der Datenschutzerklärung und im Beratungsgespräch.'],
];
/** FAQ-Einträge inkl. konfigurationsabhängiger Antworten (Preis, Kündigung nur falls in config gesetzt). */
export const faqItems = (c) => {
  const min = minMonthly(c);
  const base = FAQ.filter(([q]) => min != null || q !== 'Was kostet Telvo?').map(([q, a]) => [q, a.replace('{{min}}', min)]);
  return c.pricing.contractNote ? [...base, ['Wie lange läuft der Vertrag, wie kann ich kündigen?', c.pricing.contractNote]] : base;
};
export const faq = (c) => {
  const items = faqItems(c);
  return `
<section class="section section--sand" id="faq" aria-labelledby="faq-title">
  <div class="container faq__grid">
    <div class="faq__intro">
      ${sectionHead({ eyebrow: 'FAQ', title: 'Alles, was Sie wissen müssen.', id: 'faq-title' })}
      <p class="lead">Ihre Frage ist nicht dabei? Wir antworten gern persönlich.</p>
      ${button({ label: 'Frage stellen', variant: 'secondary', ic: 'mail', attrs: 'data-open-contact="faq"' })}
    </div>
    <div class="accordion" data-accordion>
      ${items.map(([q, a], i) => `
      <div class="acc">
        <h3><button type="button" class="acc__btn" id="acc-btn-${i}" aria-expanded="false" aria-controls="acc-panel-${i}"><span>${q}</span>${icon('chevron')}</button></h3>
        <div class="acc__panel" id="acc-panel-${i}" role="region" aria-labelledby="acc-btn-${i}" hidden><p>${a}</p></div>
      </div>`).join('')}
    </div>
  </div>
</section>`;
};

/* 11 – Final CTA */
export const finalCta = (c) => `
<section class="final" aria-labelledby="final-title">
  <svg class="final__botanic" viewBox="0 0 320 420" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round">
    <path d="M60 420C70 300 90 200 150 20"/>
    <path d="M78 330c-40-10-60-40-62-80 40 6 62 34 62 80zM92 270c40-14 62-46 60-90-42 10-62 44-60 90zM108 205c-36-14-50-44-48-80 36 8 50 38 48 80zM124 150c34-12 52-40 52-76-36 8-52 36-52 76zM140 90c-22-14-30-34-28-56 24 6 32 26 28 56z"/>
    <path d="M200 420c8-80 30-150 70-230"/>
    <path d="M214 340c34-8 52-34 52-66-34 6-52 30-52 66zM232 270c-30-8-42-32-40-60 30 6 42 28 40 60zM250 220c28-10 42-34 42-62-30 8-42 30-42 62z"/>
  </svg>
  <div class="container final__inner">
    <div class="final__copy">
      <h2 id="final-title" class="h2">Ihr nächster Anruf könnte schon von Telvo übernommen werden.</h2>
      <p class="lead">Starten Sie mit dem Wizard, hören Sie vorher ein Beispielgespräch oder sprechen Sie mit uns über Ihren Einsatz.</p>
      <div class="stack">
        ${button({ label: startCta(c).label, href: startCta(c).href, variant: 'green' })}
        ${button({ label: 'Beispielgespräch anhören', href: '/#demo', variant: 'glass' })}
        ${button({ label: 'Mit Unterstützung einrichten', href: '/einrichtung.html?weg=telvo', variant: 'glass' })}
        ${button({ label: 'Beratung anfragen', variant: 'glass', attrs: 'data-open-contact="beratung"' })}
      </div>
    </div>
  </div>
</section>`;

/* 12 – Footer */
export const footer = (c) => {
  const co = c.company;
  const L = c.legal;
  const legal = (url, page, label) => `<li><a href="${esc(url || page)}"${url ? ' rel="noopener"' : ''}>${label}</a></li>`;
  return `
<footer class="footer">
  <div class="container footer__grid">
    <div class="footer__brand">
      ${logo()}
      <p>${esc(c.brand.description)}</p>
      <p class="footer__copy">© ${new Date().getFullYear()} ${esc(co.legalName || c.brand.name)}. Alle Rechte vorbehalten.${c.preview ? ' <span class="footer__prev">Vorschau-/Entwicklungsversion</span>' : ''}</p>
    </div>
    <nav aria-label="Produkt"><h3 class="footer__h">Produkt</h3><ul>
      <li><a href="/#produkt">Funktionen</a></li><li><a href="/#branchen">Branchen</a></li><li><a href="/#preise">Preise</a></li><li><a href="/#so-funktionierts">So funktioniert’s</a></li><li><a href="/einrichtung.html">Selbst einrichten</a></li>${hasPortal(c) ? `<li><a href="${esc(signupHref(c))}">Konto erstellen</a></li>${loginHref(c) ? `<li><a href="${esc(loginHref(c))}">Anmelden</a></li>` : ''}` : ''}<li><a href="/#faq">FAQ</a></li></ul></nav>
    <nav aria-label="Unternehmen"><h3 class="footer__h">Unternehmen</h3><ul>
      ${c.links.about ? `<li><a href="${esc(c.links.about)}">Über uns</a></li>` : ''}
      <li><a href="/kontakt.html">Kontakt</a></li><li><a href="/ki-und-aufzeichnung.html">KI und Aufzeichnung</a></li></ul></nav>
    <nav aria-label="Rechtliches"><h3 class="footer__h">Rechtliches</h3><ul>
      ${legal(L.imprintUrl, '/impressum.html', 'Impressum')}${legal(L.privacyUrl, '/datenschutz.html', 'Datenschutz')}
      <li><button type="button" class="linklike" data-open-cookies>Cookie-Einstellungen</button></li>
      ${legal(L.termsUrl, '/agb.html', 'AGB')}<li><a href="/avv.html">Auftragsverarbeitung (AVV)</a></li></ul></nav>
    <div><h3 class="footer__h">Kontakt</h3><ul class="footer__contact">
      ${co.email ? `<li>${icon('mail')}<a href="mailto:${esc(co.email)}">${esc(co.email)}</a></li>` : ''}
      ${co.phone ? `<li>${icon('phone')}<a href="tel:${esc(co.phone.tel)}">${esc(co.phone.display)}</a></li>` : ''}
      ${co.location ? `<li>${icon('pin')}<span>${esc(co.location)}</span></li>` : ''}
      ${co.social.map((s) => `<li><a href="${esc(s.href)}" rel="noopener noreferrer">${esc(s.label)}</a></li>`).join('')}
      <li><button type="button" class="linklike" data-open-contact="kontakt">Nachricht schreiben</button></li>
    </ul></div>
  </div>
</footer>`;
};

/* Dialoge: Kontakt & Cookies */
export const dialogs = (c, o = {}) => `
<dialog class="dialog" id="contact-dialog" aria-labelledby="contact-title" data-contact data-endpoint="${esc(c.contact.formEndpoint || '')}" data-email="${esc(c.company.email || '')}">
  <form method="dialog" class="dialog__close-form"><button class="dialog__x" aria-label="Schließen">${icon('close')}</button></form>
  <h2 id="contact-title" class="h3">Sprechen wir über Ihren Telefonassistenten.</h2>
  <p class="dialog__lead" data-contact-lead>Hinterlassen Sie uns Ihre Nachricht – wir melden uns bei Ihnen.</p>
  ${c.preview && !c.contact.formEndpoint && !c.company.email ? '<p class="dialog__preview" role="note"><strong>Vorschau:</strong> Es werden keine Daten verarbeitet oder übermittelt.</p>' : ''}
  <form class="form" data-contact-form novalidate>
    <label>Name<input name="name" autocomplete="name" required></label>
    <label>E-Mail<input name="email" type="email" autocomplete="email" required></label>
    <label>Telefon <span class="opt">(optional)</span><input name="phone" type="tel" autocomplete="tel"></label>
    <label>Unternehmen / Branche <span class="opt">(optional)</span><input name="company" autocomplete="organization"></label>
    <label>Anliegen<select name="topic">
      <option value="demo">Demo</option><option value="beratung">Beratung</option>
      ${c.pricing.plans.map((p) => `<option value="${p.id}">Paket ${p.name}</option>`).join('')}
      <option value="faq">Allgemeine Frage</option><option value="kontakt">Sonstiges</option></select></label>
    <label>Nachricht <span class="opt">(optional)</span><textarea name="message" rows="3"></textarea></label>
    <label class="check"><input type="checkbox" name="consent" required><span>Ich bin einverstanden, dass meine Angaben zur Bearbeitung meiner Anfrage verwendet werden. Siehe <a href="${esc(c.legal.privacyUrl || '/datenschutz.html')}">Datenschutz</a>.</span></label>
    <p class="form__msg" role="alert" data-contact-msg hidden></p>
    ${button({ label: 'Anfrage senden', variant: 'primary', type: 'submit', attrs: 'data-submit', className: 'btn--block' })}
  </form>
</dialog>

${o.callback ? `<dialog class="dialog dialog--cb" id="callback-dialog" aria-labelledby="cb-title" aria-describedby="cb-lead" data-callback data-endpoint="${esc(c.callback.endpoint)}" data-consent-version="${esc(c.callback.consentVersion)}" data-countries="${esc(c.callback.countries.join(','))}">
  <form method="dialog" class="dialog__close-form"><button class="dialog__x" aria-label="Schließen">${icon('close')}</button></form>
  <h2 id="cb-title" class="h3">Lassen Sie sich von Telvo anrufen.</h2>
  <p id="cb-lead" class="dialog__lead">Geben Sie Ihre Telefonnummer ein und erleben Sie Ihren KI-Telefonassistenten in einem persönlichen Testanruf.</p>
  <p class="cb__notice" data-cb-unavailable ${c.callback.endpoint ? 'hidden' : ''}>${c.preview ? '<strong>Vorschau:</strong> Es werden keine Daten verarbeitet; Testanrufe sind nicht freigeschaltet.' : 'Testanrufe sind derzeit noch nicht verfügbar.'} Hören Sie sich stattdessen das Beispielgespräch an oder <a href="/einrichtung.html">richten Sie Telvo selbst ein</a>.</p>
  <form class="form" data-cb-form novalidate>
    <label>Telefonnummer
      <input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="z. B. 0151 23456789" required aria-describedby="cb-phone-msg cb-phone-hint" maxlength="40">
      <small id="cb-phone-hint" class="cb__hint">Mit Vorwahl, z. B. 0151 … oder +49 151 …. Derzeit nur Rufnummern in Deutschland.</small>
      <span id="cb-phone-msg" class="cb__err" role="alert" data-cb-phone-msg hidden></span>
    </label>
    <label>Demo-Szenario <span class="opt">(optional)</span>
      <select name="scenario" data-cb-scenario>${c.callback.scenarios.map(([id, l]) => `<option value="${esc(id)}">${esc(l)}</option>`).join('')}</select>
    </label>
    <div class="cb__hp" aria-hidden="true"><label>Bitte leer lassen<input name="hp" type="text" tabindex="-1" autocomplete="off" data-lpignore="true" data-1p-ignore></label></div>
    <label class="check"><input type="checkbox" name="consent" required aria-describedby="cb-consent-msg"><span>Ich möchte einmalig einen Testanruf an diese Nummer erhalten. Ich habe den <a href="${esc(c.legal.privacyUrl || '/datenschutz.html')}" target="_blank" rel="noopener">Datenschutzhinweis</a> gelesen.</span></label>
    <span id="cb-consent-msg" class="cb__err" role="alert" data-cb-consent-msg hidden></span>
    <details class="cb__priv"><summary>Was passiert mit meiner Nummer?</summary>
      <ul>
        <li>Verwendet wird sie nur für diesen einen Testanruf, nicht für Werbung.</li>
        <li>Am Telefon meldet sich eine künstliche Intelligenz und sagt das gleich zu Beginn.</li>
        <li>Das Gespräch wird nicht aufgezeichnet. Es werden keine echten Kundendaten verwendet.</li>
        <li>Wir speichern Ihre Nummer nicht im Klartext, Anfragedaten werden nach kurzer Frist gelöscht.</li>
      </ul>
    </details>
    <p class="form__msg" role="alert" data-cb-msg hidden></p>
    ${button({ label: 'Jetzt Anruf erhalten', variant: 'primary', ic: 'phone', type: 'submit', attrs: 'data-cb-submit', className: 'btn--block' })}
  </form>
  <div class="cb__done" data-cb-done hidden tabindex="-1">
    <p class="cb__sim" data-cb-sim hidden><strong>Simulation:</strong> Es wird kein echter Anruf ausgelöst.</p>
    <h3 class="h4" data-cb-done-title>Anfrage erhalten</h3>
    <ol class="cb__steps" data-cb-steps aria-label="Status Ihres Testanrufs"></ol>
    <p class="cb__status" role="status" aria-live="polite" data-cb-status></p>
    <div class="cb__actions">
      <button type="button" class="btn btn--secondary" data-cb-cancel hidden>Anruf abbrechen</button>
      <button type="button" class="btn btn--secondary" data-cb-again hidden>Neue Anfrage</button>
    </div>
  </div>
</dialog>` : ''}

<dialog class="dialog dialog--sm" id="cookie-dialog" aria-labelledby="cookie-title">
  <form method="dialog" class="dialog__close-form"><button class="dialog__x" aria-label="Schließen">${icon('close')}</button></form>
  <h2 id="cookie-title" class="h3">Cookie-Einstellungen</h2>
  <p>Diese Website setzt aktuell nur technisch notwendige Speicherung ein und verwendet keine Tracking- oder Marketing-Cookies. Es ist daher keine Einwilligung erforderlich.</p>
  <p class="dialog__small">Sollten künftig optionale Dienste eingebunden werden, können Sie Ihre Auswahl hier verwalten.</p>
</dialog>
<div class="toast" role="status" aria-live="polite" data-toast hidden></div>`;
