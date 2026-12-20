/* Telefonie-Adapter für die Einrichtung (Rufnummer + Weiterleitung). Treiber (TELVO_TELEPHONY_DRIVER):
     none      – nicht konfiguriert: die Einrichtung stoppt mit dem Status „blocked“ und einer verständlichen Meldung.
     sandbox   – SIMULATION: es wird keine Rufnummer bestellt oder geschaltet; der Auftrag kann nie aktiv werden (Modus „sandbox“).
     sipgate   – Live-Anbindung (VORBEREITET): Telvo-eigene Rufnummern aus dem Pool (vom Betreiber eingetragen, Tabelle number_pool).
                 Verlangt die ausdrückliche Betreiberbestätigung, dass die Pool-Nummern beim Anbieter auf voice.telvo.de zeigen
                 (TELVO_TELEPHONY_ROUTING_CONFIRMED=1). Eine Bestellung neuer Nummern beim Anbieter findet NICHT automatisch statt.
     test-live – nur außerhalb der Produktion (Automatiktests): verhält sich wie „live“, ohne Anbieter zu kontaktieren.
   Der Adapter entscheidet nur, OB und WIE eine Nummer bereitgestellt werden kann. Die Aktivierung selbst geschieht nie hier,
   sondern ausschließlich über operator_activate_job() in der Datenbank. */

export const TELEPHONY_DRIVERS = ['none', 'sandbox', 'sipgate', 'test-live'];

export function createTelephony({ config }) {
  const t = config.telephony;
  const driver = t.driver;
  const live = driver === 'sipgate' || driver === 'test-live';
  const blocked = (code, message) => Object.assign(new Error(message), { blocked: true, code });
  return {
    driver, live, sandbox: driver === 'sandbox',
    capabilities: () => ({
      driver, live, simulated: driver === 'sandbox' || driver === 'test-live',
      realTestCall: false,   // kostenpflichtige Testanrufe sind nicht freigegeben; es gibt nur den automatischen Selbsttest und simulierte Testgespräche
      note: driver === 'none' ? 'Telefonieanbieter nicht konfiguriert.' : driver === 'sandbox' ? 'Sandbox: simuliert, es wird keine Rufnummer geschaltet und nichts aktiviert.'
        : driver === 'test-live' ? 'Testtreiber (nur Entwicklung/Test).' : 'Telefonieanbieter vorbereitet (Telvo-Rufnummern aus dem Pool).',
    }),
    /** Stellt die Telefonie für einen Assistenten bereit. `claim` reserviert eine Pool-Nummer (Datenbankfunktion). */
    async prepare({ variant, existingNumber, claim }) {
      if (driver === 'none') throw blocked('telefonie_nicht_konfiguriert', 'Der Telefonieanbieter ist noch nicht eingerichtet. Telvo wurde informiert; Ihre Angaben bleiben gespeichert.');
      if (driver === 'sandbox') {
        return { mode: 'sandbox', telephony: { provider: 'sandbox', sandbox: true, variant, existingNumber: existingNumber || null, didE164: null, forwardingTarget: null,
          note: 'SANDBOX: Es wurde keine Rufnummer bestellt oder geschaltet. Dieser Durchlauf kann nicht in den Live-Betrieb übergehen.' } };
      }
      if (driver === 'sipgate' && !t.routingConfirmed) throw blocked('routing_nicht_bestaetigt', 'Die Anbindung der Telvo-Rufnummern an die Voice-Infrastruktur ist noch nicht bestätigt (Betreiber).');
      const n = await claim();
      if (!n) throw blocked('keine_freie_rufnummer', 'Aktuell ist keine freie Telvo-Rufnummer verfügbar. Telvo wurde informiert.');
      return { mode: 'live', telephony: { provider: n.provider, sandbox: driver === 'test-live', variant, existingNumber: existingNumber || null, didE164: n.did_e164,
        forwardingTarget: variant === 'weiterleitung' ? n.did_e164 : null,
        note: variant === 'weiterleitung' ? `Leiten Sie Ihre bestehende Nummer an ${n.did_e164} weiter. Erst danach erreichen Anrufe den Assistenten.` : `Ihre neue Telvo-Rufnummer lautet ${n.did_e164}.` } };
    },
  };
}
