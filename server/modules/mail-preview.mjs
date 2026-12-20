/* Vorschau für Betreiber: rendert eine Vorlage mit Beispieldaten (Klartext + HTML) – ohne Datenbank, ohne Versand.
   Aufruf: node scripts/operator.mjs mail-preview <vorlage> [--html]   |   node scripts/operator.mjs mail-preview --list */
import { TEMPLATES } from './notify.mjs';
import { SAMPLE_DATA } from './mail-templates.mjs';
import { withFooter, toHtml } from './mail-layout.mjs';

export const templateNames = () => Object.keys(TEMPLATES).sort();
export function previewMail(template, config, data = {}) {
  const t = TEMPLATES[template];
  if (!t) throw new Error(`Unbekannte Vorlage „${template}“. Verfügbar: ${templateNames().join(', ')}`);
  const m = t({ ...SAMPLE_DATA, ...data });
  const text = withFooter(m.body, config, { preview: true });
  return { template, subject: m.subject, text, html: toHtml({ subject: m.subject, text, config, preview: true }), marketing: template.startsWith('marketing_info') };
}
