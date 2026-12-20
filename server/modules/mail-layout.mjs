/* Einheitliches Layout für alle E-Mails: Klartext (immer) + einfaches HTML (multipart/alternative), Fußzeile aus den Betreiberdaten.
   Fehlende Betreiberdaten werden NIE erfunden: im Echtversand erscheint dann nur „Telvo“, in der Vorschau eine sichtbare Platzhalter-Markierung. */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const operatorComplete = (config) => Boolean(config.operator.name && config.operator.address && config.operator.email);

export function footerLines(config, { preview = false } = {}) {
  const o = config.operator;
  if (operatorComplete(config)) return ['Telvo', `${o.name} · ${o.address}`, o.email];
  return preview ? ['Telvo', '[PLATZHALTER: Betreiberangaben (Name, Anschrift, E-Mail) sind noch nicht hinterlegt – TELVO_OPERATOR_NAME / _ADDRESS / _EMAIL]'] : ['Telvo'];
}
export const withFooter = (text, config, opts) => `${text}\n\n—\n${footerLines(config, opts).join('\n')}`;

/** Nur http(s)-Adressen werden verlinkt; alles andere bleibt Text. */
function paragraphHtml(p) {
  return esc(p).replace(/\n/g, '<br>').replace(/(https?:\/\/[^\s<&]+(?:&amp;[^\s<&]+)*)/g, (u) => `<a href="${u}" style="color:#1d4ed8">${u}</a>`);
}
export function toHtml({ subject, text, config, preview = false }) {
  const i = text.lastIndexOf('\n\n—\n'); const body = i < 0 ? text : text.slice(0, i), foot = i < 0 ? '' : text.slice(i + 4);
  const paras = body.split(/\n\n/).map((p) => `<p style="margin:0 0 14px;line-height:1.55">${paragraphHtml(p)}</p>`).join('');
  const f = (foot || footerLines(config, { preview }).join('\n')).split('\n').map(esc).join('<br>');
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${esc(subject)}</title></head><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1f2937">`
    + `<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:28px"><div style="font-weight:700;font-size:18px;margin-bottom:18px">Telvo</div>${paras}`
    + `<div style="border-top:1px solid #e5e7eb;margin-top:20px;padding-top:12px;font-size:12px;color:#6b7280;line-height:1.5">${f}</div></div></body></html>`;
}
