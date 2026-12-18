'use strict';
/**
 * Rufnummern-Prüfung und Normalisierung nach E.164 (ohne Abhängigkeiten).
 * Eine Quelle für Browser (`TelvoPhone`) und Server (Node-Import), wie das Konfigurationsmodell.
 *
 * Wichtig: Das ist eine Plausibilitätsprüfung (Format, Länge, erlaubte Zielländer, Sonderrufnummern).
 * Sie prüft NICHT, ob eine Nummer vergeben ist oder erreichbar. Für eine vollständige Prüfung aller
 * Länderpläne ist libphonenumber (bzw. `libphonenumber-js`) vorgesehen; die Installation ist nicht erfolgt.
 */
(function (root) {
  /** Zielländer mit Länge der nationalen Rufnummer (ohne Landesvorwahl, ohne führende 0) und gesperrten Präfixen. */
  const COUNTRIES = {
    DE: { cc: '49', nsn: [5, 13], blocked: ['900', '137', '180', '181', '190', '118', '700', '800', '32'], label: 'Deutschland' },
    AT: { cc: '43', nsn: [4, 13], blocked: ['900', '901', '930', '931', '810', '820', '800'], label: 'Österreich' },
    CH: { cc: '41', nsn: [9, 9], blocked: ['900', '901', '906', '800', '84'], label: 'Schweiz' },
  };
  const DEFAULT_ALLOWED = ['DE'];   // zunächst nur Deutschland; weitere Länder über Konfiguration

  const REASONS = {
    leer: 'Bitte geben Sie eine Telefonnummer ein.',
    zeichen: 'Die Nummer darf nur Ziffern, Leerzeichen und die Zeichen + ( ) - / . enthalten.',
    format: 'Bitte geben Sie die Nummer mit Vorwahl ein, z. B. 0151 23456789 oder +49 151 23456789.',
    laenge: 'Die Nummer hat eine ungewöhnliche Länge. Bitte prüfen Sie Ihre Eingabe.',
    land: 'Diese Landesvorwahl wird nicht unterstützt.',
    nicht_erlaubt: 'Testanrufe sind derzeit nur in Deutschland möglich.',
    sondernummer: 'Service- und Sonderrufnummern sind für Testanrufe nicht möglich.',
  };

  const fail = (reason) => ({ ok: false, reason, message: REASONS[reason] });

  /**
   * @param {string} input Eingabe des Nutzers
   * @param {{defaultRegion?: string, allowed?: string[]}} [opt]
   * @returns {{ok:true,e164:string,country:string,national:string}|{ok:false,reason:string,message:string}}
   */
  function normalize(input, opt = {}) {
    const allowed = (opt.allowed && opt.allowed.length ? opt.allowed : DEFAULT_ALLOWED).filter((c) => COUNTRIES[c]);
    const region = COUNTRIES[opt.defaultRegion || 'DE'] ? (opt.defaultRegion || 'DE') : 'DE';
    if (typeof input !== 'string') return fail('leer');
    let s = input.trim();
    if (!s) return fail('leer');
    if (s.length > 40) return fail('laenge');
    if (!/^[+\d\s()\-./]+$/.test(s)) return fail('zeichen');
    if (s.indexOf('+') > 0 || (s.match(/\+/g) || []).length > 1) return fail('format');

    let digits = s.replace(/[^\d+]/g, '');
    if (digits.startsWith('00')) digits = '+' + digits.slice(2);
    else if (digits.startsWith('0')) digits = '+' + COUNTRIES[region].cc + digits.slice(1);   // nationale Schreibweise
    if (!digits.startsWith('+')) return fail('format');
    digits = digits.slice(1);
    if (!/^\d+$/.test(digits)) return fail('format');
    if (digits.length > 15) return fail('laenge');   // E.164: höchstens 15 Ziffern

    const code = Object.keys(COUNTRIES).find((k) => digits.startsWith(COUNTRIES[k].cc));
    if (!code) return fail('land');
    if (!allowed.includes(code)) return fail('nicht_erlaubt');
    const c = COUNTRIES[code];
    let nsn = digits.slice(c.cc.length);
    if (nsn.startsWith('0')) nsn = nsn.slice(1);          // „+49 (0) 151 …“
    if (nsn.startsWith('0') || !nsn) return fail('format');
    if (nsn.length < c.nsn[0] || nsn.length > c.nsn[1]) return fail('laenge');
    if (/^(\d)\1+$/.test(nsn)) return fail('format');       // 1111111…
    if (c.blocked.some((p) => nsn.startsWith(p))) return fail('sondernummer');
    return { ok: true, e164: '+' + c.cc + nsn, country: code, national: nsn };
  }

  /** Maskierung für Logs und Anzeige: Landesvorwahl und letzte zwei Ziffern. */
  function mask(e164) {
    if (typeof e164 !== 'string' || e164.length < 6) return '***';
    return e164.slice(0, 3) + '•'.repeat(Math.max(3, e164.length - 5)) + e164.slice(-2);
  }

  const api = { COUNTRIES, DEFAULT_ALLOWED, REASONS, normalize, mask };
  root.TelvoPhone = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
