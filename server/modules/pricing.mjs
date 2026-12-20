/* Reine Preislogik (keine Datenbank, keine Seiteneffekte). Alle Beträge sind ganze Cent; Währung ausschließlich EUR.
   Rundung (eindeutig): Jahresbetrag = kaufmännisch gerundet (halbe Cent nach oben) auf ganze Cent aus Monatspreis × 12 × (100 − Rabatt %) / 100,
   gerechnet in Ganzzahlen (keine Gleitkomma-Rundungsfehler). Der „Preis je Monat“ im Jahrestarif ist nur eine Anzeige (Jahresbetrag / 12, kaufmännisch gerundet);
   abgerechnet wird immer der Jahresbetrag. Die SQL-Funktion operator_verify_payment rechnet identisch (Ganzzahl-Division mit +50).
   Diese Funktionen enthalten KEINE Preise: Preise stehen in der Tabelle `plans` bzw. `plan_versions`. */
import { createHmac } from 'node:crypto';
export const CURRENCY = 'EUR';
export const INTERVALS = ['monthly', 'yearly'];
export const MAX_CENTS = 10_000_000;
export const MAX_DISCOUNT_PCT = 50;

const isInt = (n) => Number.isSafeInteger(n);
const halfUpDiv = (num, den) => Math.floor((2 * num + den) / (2 * den));   // num >= 0, den > 0

/** Betrag in Cent für ein Intervall. `plan`: { monthlyCents, yearlyDiscountPct }. null = „auf Anfrage“. */
export function amountCents(plan, interval) {
  if (!INTERVALS.includes(interval)) throw new RangeError('Ungültiges Intervall.');
  const m = plan?.monthlyCents; if (m == null) return null;
  const d = plan.yearlyDiscountPct ?? 0;
  if (!isInt(m) || m < 0 || !isInt(d) || d < 0 || d > MAX_DISCOUNT_PCT) throw new RangeError('Ungültige Preisangaben.');
  if (interval === 'monthly') return m;
  return halfUpDiv(m * 12 * (100 - d), 100);
}

/** Anzeige des Jahrestarifs (Ersparnis gegenüber 12 Monatsbeiträgen inklusive). */
export function yearlyView(plan) {
  const total = amountCents(plan, 'yearly'); if (total == null) return null;
  return { discountPct: plan.yearlyDiscountPct ?? 0, totalCents: total, perMonthCents: halfUpDiv(total, 12), savingsCents: plan.monthlyCents * 12 - total };
}

/** Prüft und normalisiert Tarif-Änderungen (Betreiber). Gibt { ok, values, errors } zurück; `values` enthält nur gesetzte Schlüssel (snake_case wie in der DB). */
export function validatePlanChanges(input) {
  const errors = {}, values = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, values, errors: { _: 'Objekt erwartet' } };
  for (const [k, v] of Object.entries(input)) {
    if (['monthly_cents', 'setup_cents', 'included_minutes'].includes(k)) {
      if (v === null) values[k] = null;
      else if (isInt(v) && v >= 0 && v <= MAX_CENTS) values[k] = v;
      else errors[k] = `ganze Zahl von 0 bis ${MAX_CENTS} oder null`;
    } else if (k === 'yearly_discount_pct') {
      if (isInt(v) && v >= 0 && v <= MAX_DISCOUNT_PCT) values[k] = v; else errors[k] = `ganze Zahl von 0 bis ${MAX_DISCOUNT_PCT}`;
    } else if (k === 'price_confirmed') {
      if (typeof v === 'boolean') values[k] = v; else errors[k] = 'true oder false';
    } else errors[k] = 'unbekanntes Feld';
  }
  if (!Object.keys(input).length) errors._ = 'keine Änderung angegeben';
  if (values.price_confirmed === true && values.monthly_cents === null) errors.price_confirmed = 'ein Preis „auf Anfrage“ kann nicht bestätigt sein';
  return { ok: Object.keys(errors).length === 0, values, errors };
}

/** Teilbetrag bei einem Upgrade mitten im Zeitraum (NUR Berechnung/Anzeige; es wird nichts abgebucht).
    differenceCents = (neuer − alter Betrag des Intervalls) × verbleibender Anteil, kaufmännisch gerundet; nie negativ. */
export function prorationCents({ fromCents, toCents, periodStart, periodEnd, now = Date.now() }) {
  const s = +new Date(periodStart), e = +new Date(periodEnd), n = +new Date(now);
  if (![fromCents, toCents].every(isInt) || !(e > s)) return { differenceCents: 0, remainingDays: 0, fraction: 0 };
  const remaining = Math.min(Math.max(e - n, 0), e - s), total = e - s;
  const diff = Math.max(0, toCents - fromCents);
  return { differenceCents: halfUpDiv(diff * remaining, total), remainingDays: Math.ceil(remaining / 86400e3), fraction: remaining / total };
}

/** Beträge, die für ein Zahlungsereignis eines Abos als „passend“ gelten: Preis der Abo-Version und – für Verlängerungen – der aktuellen Version. */
export function acceptableAmounts(versions, interval) {
  const out = new Set();
  for (const v of versions) { if (!v) continue; const a = amountCents({ monthlyCents: v.monthly_cents, yearlyDiscountPct: v.yearly_discount_pct }, interval); if (a != null) out.add(a); }
  return [...out];
}

/** Prüft ein Zahlungsereignis gegen die Erwartung. Gibt eine Liste von Abweichungen zurück (leer = passt). */
export function paymentMismatches({ amountCents: got, currency, planId, interval }, expected) {
  const r = [];
  if (!isInt(got) || got < 0) r.push('betrag_fehlt');
  else if (!expected.amounts.includes(got)) r.push('betrag');
  if (currency !== CURRENCY) r.push('waehrung');
  if (!expected.plans.includes(planId)) r.push('plan');
  if (interval !== expected.interval) r.push('intervall');
  return r;
}

/** Fortlaufende Belegnummer je Mandant: <Präfix>-<8 Zeichen Mandanten-ID>-<laufende Nummer, 6-stellig>. */
export function invoiceNumber({ tenantId, seq, simulated }) {
  return `${simulated ? 'TEST' : 'TV'}-${String(tenantId).replace(/-/g, '').slice(0, 8).toUpperCase()}-${String(seq).padStart(6, '0')}`;
}

/** M1: HMAC über den Ereigniskern eines Zahlungsereignisses (Schlüssel TELVO_PAYMENT_EVENT_KEY). Wird vom Webhook-Pfad beim Speichern berechnet und vom Betreiber-Worker
    unabhängig neu berechnet; die Datenbank vergleicht nur und kennt den Schlüssel nie. Felder in der gespeicherten Form (Länge/NULL wie in billing_events). */
export function eventMac(key, tenantId, e) {
  const f = (v) => (v === null || v === undefined ? '' : String(v));
  return createHmac('sha256', String(key)).update(['v1', tenantId, e.event_id, e.type, f(e.amount_cents), f(e.currency), f(e.plan_id), f(e.billing_interval)].join('\n')).digest('hex');
}
