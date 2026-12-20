/* Zahlungs-SANDBOX (Simulation, nie Produktion): erzeugt Szenarien-Ereignisse im selben Format wie ein echter Anbieter. Die Ereignisse werden vom Aufrufer
   signiert und laufen durch DENSELBEN Webhook-Pfad (Signaturprüfung, Referenz-Zuordnung, billing.applyEvent) wie echte Ereignisse. Es fließt kein Geld;
   Abos sind simulated=true und können nie live aktiviert werden. */
import { randomBytes } from 'node:crypto';

export const SCENARIOS = {
  erfolg: 'Zahlung erfolgreich (passender Betrag)',
  fehlschlag: 'Zahlung fehlgeschlagen',
  abbruch: 'Checkout abgebrochen',
  betrag_abweichend: 'Zahlung mit falschem Betrag',
  waehrung_abweichend: 'Zahlung in falscher Währung',
  intervall_abweichend: 'Zahlung mit falschem Abrechnungsintervall',
  plan_abweichend: 'Zahlung für einen anderen Tarif',
  verlaengerung: 'Verlängerung (Zahlung + neuer Zeitraum)',
  zahlung_fehlgeschlagen: 'Folgezahlung fehlgeschlagen (Zahlungsproblem)',
  periodenende: 'Zeitraum nach Kündigung beendet',
  wiederholung: 'Letztes Ereignis erneut zustellen (Replay)',
};
const last = new Map();   // tenantId -> letzter Rohtext (für „wiederholung“)

/** info: Ergebnis von billing.checkoutInfo. Gibt eine Liste von Ereignissen zurück oder wirft einen Fehler mit .code. */
export function buildScenario(name, info, tenantId, now = new Date()) {
  if (!Object.hasOwn(SCENARIOS, name)) { const e = new Error('Unbekanntes Szenario.'); e.code = 'szenario'; throw e; }
  if (name === 'wiederholung') { const raw = last.get(tenantId); if (!raw) { const e = new Error('Es gibt noch kein Ereignis zum Wiederholen.'); e.code = 'leer'; throw e; } return [{ raw }]; }
  if (!info?.reference) { const e = new Error('Es gibt keine offene Checkout-Sitzung. Wählen Sie zuerst einen Tarif.'); e.code = 'kein_checkout'; throw e; }
  const base = (type, over = {}) => ({ id: 'sbx_' + randomBytes(8).toString('hex'), type, reference: info.reference, occurredAt: now.toISOString(), ...over });
  const pay = (over = {}) => base('payment_succeeded', { amountCents: info.status === 'ausgewaehlt' ? info.expectedAmountCents : info.priceCents, currency: 'EUR', planId: info.planId, interval: info.interval, ...over });
  const list = {
    erfolg: [pay()], fehlschlag: [base('payment_failed')], abbruch: [base('checkout_canceled')],
    betrag_abweichend: [pay({ amountCents: Math.max(0, (info.status === 'ausgewaehlt' ? info.expectedAmountCents : info.priceCents) - 100) })],
    waehrung_abweichend: [pay({ currency: 'USD' })],
    intervall_abweichend: [pay({ interval: info.interval === 'yearly' ? 'monthly' : 'yearly' })],
    plan_abweichend: [pay({ planId: info.planId === 'starter' ? 'business' : 'starter' })],
    verlaengerung: [pay(), base('period_renewed')],
    zahlung_fehlgeschlagen: [base('payment_failed')], periodenende: [base('period_ended')],
  }[name];
  return list.map((o) => ({ raw: JSON.stringify(o) }));
}
export const rememberLast = (tenantId, raw) => last.set(tenantId, raw);
