/* Übersicht aller externen Integrationen und ihres tatsächlichen Zustands – ehrlich, ohne Geheimnisse.
   Stufen: live (echter Anbieter konfiguriert) | vorbereitet (Code bereit, Zugang/Freigabe fehlt) | simuliert (Test/Sandbox, nie produktiv) | aus.
   Wird beim Start protokolliert und vom Betreiber-Werkzeug (scripts/integrations.mjs) ausgegeben. */
export function integrationReport(config) {
  const r = [];
  const add = (id, level, detail, missing = []) => r.push({ id, level, detail, missing });
  const m = config.mail;
  if (config.mailDriver === 'smtp') add('email', 'live', `SMTP an ${m.host} (Absender ${m.fromInfo})`); else add('email', 'vorbereitet', 'Nachrichten werden nur in der Outbox abgelegt (kein Versand).', ['TELVO_MAIL_DRIVER=smtp', 'TELVO_SMTP_HOST', 'TELVO_MAIL_FROM_INFO', 'TELVO_MAIL_DOMAIN_VERIFIED=1']);
  if (config.paymentDriver === 'checkout') add('zahlung', 'live', 'Gehosteter Checkout mit signierten Webhooks'); else if (config.paymentDriver === 'mock') add('zahlung', 'simuliert', 'Mock-Zahlung (nie Produktion)'); else add('zahlung', 'vorbereitet', 'Tarif wird nur vorgemerkt; keine Zahlung.', ['TELVO_PAYMENT_DRIVER=checkout', 'TELVO_PAYMENT_CHECKOUT_URL', 'TELVO_PAYMENT_API_KEY', 'TELVO_PAYMENT_WEBHOOK_SECRET', 'TELVO_PAYMENT_RETURN_BASE']);
  const t = config.telephony;
  if (t.driver === 'sipgate') add('telefonie', t.routingConfirmed ? 'live' : 'vorbereitet', t.routingConfirmed ? 'Telvo-Rufnummern aus dem Pool' : 'Routing der Pool-Nummern auf die Voice-Infrastruktur nicht bestätigt', t.routingConfirmed ? [] : ['TELVO_TELEPHONY_ROUTING_CONFIRMED=1']);
  else if (t.driver === 'sandbox' || t.driver === 'test-live') add('telefonie', 'simuliert', `Treiber ${t.driver}: nichts wird geschaltet bzw. nur Test`); else add('telefonie', 'vorbereitet', 'Kein Telefonieanbieter: Einrichtungen enden im Status „blocked“.', ['TELVO_TELEPHONY_DRIVER=sipgate', 'Rufnummern im Pool (scripts/operator.mjs pool-add)', 'TELVO_TELEPHONY_ROUTING_CONFIRMED=1']);
  add('voice', config.voice?.missing?.length ? 'vorbereitet' : (config.voice?.allowReal ? 'live' : 'simuliert'), config.voice?.missing?.length ? 'Voice-Dienst nicht konfiguriert' : 'Voice-Dienst konfiguriert', config.voice?.missing || []);
  add('bot_schutz', config.botcheck.mode === 'turnstile' ? 'live' : config.botcheck.mode === 'basic' ? 'live' : 'aus', config.botcheck.mode ? `Modus ${config.botcheck.mode}` : 'aus (nur lokal/Test; in Produktion Pflicht)', config.botcheck.mode ? [] : ['TELVO_BOTCHECK=basic|turnstile']);
  add('betreiber_db', config.db.operatorUrl ? 'live' : 'vorbereitet', config.db.operatorUrl ? 'Betreiberrolle konfiguriert (Aktivierung möglich)' : 'Keine Betreiberverbindung: Aktivierungen laufen nicht (Auftrag bleibt „activating“).', config.db.operatorUrl ? [] : ['TELVO_OPERATOR_DATABASE_URL (nur für den Betreiber-Worker)']);
  const o = config.operator; const miss = ['name', 'address', 'email'].filter((k) => !o[k]);
  add('betreiberdaten', miss.length ? 'vorbereitet' : 'live', miss.length ? 'Firmendaten unvollständig (Platzhalter)' : `${o.legalForm}: ${o.name}`, miss.map((k) => `TELVO_OPERATOR_${k.toUpperCase()}`));
  add('provisionierungs_worker', config.provisioningWorker ? 'live' : 'aus', config.provisioningWorker ? 'läuft im Dienst' : 'nicht im Dienst aktiv (scripts/provisioner.mjs oder TELVO_PROVISIONING_WORKER=1)');
  return r;
}
