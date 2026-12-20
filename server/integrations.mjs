/* Übersicht aller externen Integrationen und ihres tatsächlichen Zustands – ehrlich, ohne Geheimnisse.
   Stufen: live (echter Anbieter konfiguriert) | vorbereitet (Code bereit, Zugang/Freigabe fehlt) | simuliert (Test/Sandbox, nie produktiv) | aus.
   Wird beim Start protokolliert und vom Betreiber-Werkzeug (scripts/integrations.mjs) ausgegeben. */
export function integrationReport(config) {
  const r = [];
  const add = (id, level, detail, missing = []) => r.push({ id, level, detail, missing });
  const m = config.mail;
  if (config.mailDriver === 'smtp') add('email', 'live', `SMTP an ${m.host} (Absender ${m.fromInfo})`); else add('email', 'vorbereitet', 'Nachrichten werden nur in der Outbox abgelegt (kein Versand).', ['TELVO_MAIL_DRIVER=smtp', 'TELVO_SMTP_HOST', 'TELVO_MAIL_FROM_INFO', 'TELVO_MAIL_DOMAIN_VERIFIED=1']);
  if (config.paymentDriver === 'checkout') add('zahlung', 'live', 'Gehosteter Checkout mit signierten Webhooks'); else if (config.paymentDriver === 'mock') add('zahlung', 'simuliert', 'Mock-Zahlung (nie Produktion)'); else if (config.paymentDriver === 'sandbox') add('zahlung', 'simuliert', 'SANDBOX: simulierter Checkout mit signierten Test-Webhooks (nie Produktion, nie Live-Aktivierung)'); else add('zahlung', 'vorbereitet', 'Tarif wird nur vorgemerkt; keine Zahlung.', ['TELVO_PAYMENT_DRIVER=checkout', 'TELVO_PAYMENT_CHECKOUT_URL', 'TELVO_PAYMENT_API_KEY', 'TELVO_PAYMENT_WEBHOOK_SECRET', 'TELVO_PAYMENT_RETURN_BASE']);
  const t = config.telephony;
  if (t.driver === 'sipgate') add('telefonie', t.routingConfirmed ? 'live' : 'vorbereitet', t.routingConfirmed ? 'Telvo-Rufnummern aus dem Pool – Adapter gegen die echte sipgate-API NICHT verifiziert' : 'Routing der Pool-Nummern auf die Voice-Infrastruktur nicht bestätigt', t.routingConfirmed ? [] : ['TELVO_TELEPHONY_ROUTING_CONFIRMED=1']);
  else if (t.driver === 'sandbox' || t.driver === 'test-live') add('telefonie', 'simuliert', `Treiber ${t.driver}: nichts wird geschaltet bzw. nur Test`); else add('telefonie', 'vorbereitet', 'Kein Telefonieanbieter: Einrichtungen enden im Status „blocked“.', ['TELVO_TELEPHONY_DRIVER=sipgate', 'Rufnummern im Pool (scripts/operator.mjs pool-add)', 'TELVO_TELEPHONY_ROUTING_CONFIRMED=1']);
  add('telefonie_webhook', t.webhookSecret && t.driver !== 'none' ? (t.driver === 'sipgate' ? 'vorbereitet' : 'simuliert') : 'aus', t.webhookSecret && t.driver !== 'none' ? 'Provider-Ereignisse (POST /api/v1/webhooks/telephony, signiert); nur gegen die Sandbox getestet' : 'Provider-Webhook nicht aktiv', t.webhookSecret ? [] : ['TELVO_TELEPHONY_WEBHOOK_SECRET (mind. 32 Zeichen)']);
  if (t.driver === 'sandbox' || t.driver === 'test-live') add('telefonie_sandbox_modus', 'simuliert', `Sandbox-Modus: ${t.sandboxMode}`);
  add('mail_rueckblaeufer', m.webhookSecret ? 'vorbereitet' : 'aus', m.webhookSecret ? 'Bounce-/Beschwerde-Webhook (POST /api/v1/webhooks/mail, signiert); nur gegen Fake-Ereignisse getestet' : 'Rückläufer werden nur manuell über die Unterdrückungsliste verarbeitet', m.webhookSecret ? [] : ['TELVO_MAIL_WEBHOOK_SECRET (mind. 32 Zeichen)']);
  add('voice', config.voice?.missing?.length ? 'vorbereitet' : (config.voice?.allowReal ? 'live' : 'simuliert'), config.voice?.missing?.length ? 'Voice-Dienst nicht konfiguriert' : 'Voice-Dienst konfiguriert', config.voice?.missing || []);
  add('push', 'aus', 'Push-Benachrichtigungen für Apps: nicht konfiguriert (Versand-Treiber „none“; nur Geräteregistrierung und Ereignisfeed sind vorbereitet).', ['APNs-/FCM-Zugang und Versand-Treiber (nicht implementiert)']);
  // Telvo Assist (Text; Voice nutzt die Voice-Integration): ehrlich aus Konfiguration abgeleitet, ohne Geheimnisse
  { const a = config.assist;
    if (!a) add('assist', 'aus', 'nicht verdrahtet');
    else if (!a.enabled) add('assist', 'aus', 'Telvo Assist per TELVO_ASSIST_ENABLED=0 ausgeschaltet (zusätzlich DB-Schalter per scripts/operator.mjs assist-off|assist-on).');
    else if (a.provider === 'fake') add('assist', 'simuliert', 'SIMULIERT: regelbasierter Treiber (kein KI-Modell), nur Entwicklung/Test.');
    else if (a.provider === 'openai' && a.model && a.apiKey) { let real = false; try { real = /(^|\.)openai\.com$/i.test(new URL(a.baseUrl).hostname); } catch { /* ungültig */ }
      if (real && !a.allowReal) add('assist', 'vorbereitet', 'Responses-API vorbereitet; echter Host ohne Freigabe: es werden keine echten Aufrufe gesendet.', ['TELVO_ALLOW_REAL_ASSIST=1 (nur nach ausdrücklicher Freigabe)']);
      else if (!real) add('assist', 'simuliert', 'Basis-URL ist kein echter OpenAI-Host (Test/Fake-Server).');
      else add('assist', 'live', 'Responses-API-Anbindung aktiv (Modell aus OPENAI_ASSIST_MODEL).'); }
    else add('assist', 'vorbereitet', 'Telvo Assist nicht konfiguriert (kein Modell/Schlüssel).', ['OPENAI_ASSIST_MODEL', 'OPENAI_API_KEY', 'TELVO_ASSIST_PROVIDER=openai']); }
  add('bot_schutz', config.botcheck.mode === 'turnstile' ? 'live' : config.botcheck.mode === 'basic' ? 'live' : 'aus', config.botcheck.mode ? `Modus ${config.botcheck.mode}` : 'aus (nur lokal/Test; in Produktion Pflicht)', config.botcheck.mode ? [] : ['TELVO_BOTCHECK=basic|turnstile']);
  add('betreiber_db', config.db.operatorUrl ? 'live' : 'vorbereitet', config.db.operatorUrl ? 'Betreiberrolle konfiguriert (Aktivierung möglich)' : 'Keine Betreiberverbindung: Aktivierungen laufen nicht (Auftrag bleibt „activating“).', config.db.operatorUrl ? [] : ['TELVO_OPERATOR_DATABASE_URL (nur für den Betreiber-Worker)']);
  const o = config.operator; const miss = ['name', 'address', 'email'].filter((k) => !o[k]);
  add('betreiberdaten', miss.length ? 'vorbereitet' : 'live', miss.length ? 'Firmendaten unvollständig (Platzhalter)' : `${o.legalForm}: ${o.name}`, miss.map((k) => `TELVO_OPERATOR_${k.toUpperCase()}`));
  add('provisionierungs_worker', config.provisioningWorker ? 'live' : 'aus', config.provisioningWorker ? 'läuft im Dienst' : 'nicht im Dienst aktiv (scripts/provisioner.mjs oder TELVO_PROVISIONING_WORKER=1)');
  // Rechtetrennung des Workers (Migration 0006) und Geheimnisse/Transport
  if (config.db?.provisionerUrl) add('worker_rolle', 'live', 'Worker nutzt die eigene Datenbankrolle telvo_provisioner (keine Freigabe/Aktivierung/Vertragsrechte).');
  else if (config.allowSharedWorkerRole) add('worker_rolle', 'vorbereitet', 'AUSNAHME: Worker teilt die Rolle der Kunden-API (TELVO_ALLOW_SHARED_WORKER_ROLE=1) – Rechtetrennung aufgehoben; db/allow-shared-worker.sql nötig.', ['TELVO_PROVISIONER_DATABASE_URL']);
  else add('worker_rolle', config.production ? 'vorbereitet' : 'simuliert', config.production ? 'Keine eigene Worker-Rolle konfiguriert.' : 'Nur Entwicklung: Worker nutzt die App-Rolle (Einzelprozess).', ['TELVO_PROVISIONER_DATABASE_URL']);
  const dbUrls = [config.db?.url, config.db?.operatorUrl, config.db?.provisionerUrl].filter(Boolean);
  const hasTls = (u) => { try { const x = new URL(u); return /^(require|verify-ca|verify-full)$/.test(x.searchParams.get('sslmode') || '') || !x.hostname || x.hostname.startsWith('/') || ['localhost', '127.0.0.1', '::1', '[::1]'].includes(x.hostname) || x.searchParams.has('host'); } catch { return false; } };
  if (dbUrls.length) add('db_transport', dbUrls.every(hasTls) ? 'live' : 'vorbereitet', dbUrls.every(hasTls) ? 'Datenbankverbindung lokal/Socket oder mit TLS (sslmode).' : 'Datenbankverbindung ohne sslmode=require/verify-full zu einem entfernten Host: TLS ist Sache der Infrastruktur.', dbUrls.every(hasTls) ? [] : ['sslmode=verify-full in den Verbindungs-URLs']);
  if (config.db?.configured) add('mandantenkontext', config.production ? 'live' : 'simuliert', config.production ? 'Mandanten-/Benutzerkontext kryptografisch gebunden (TELVO_TENANT_CTX_KEY, Migration 0011).' : 'Nur Entwicklung: öffentlicher Entwicklungsschlüssel für den signierten Mandantenkontext (in Produktion Pflicht: TELVO_TENANT_CTX_KEY).', config.production ? [] : ['TELVO_TENANT_CTX_KEY']);
  add('rate_limits', 'vorbereitet', 'Rate-Limits liegen im Prozessspeicher je Instanz (Mehrinstanzbetrieb: je Instanz getrennt). Bot-Token-Zähler und Übergabe-Kontingente liegen dagegen in der Datenbank. Gemeinsamer Speicher (z. B. Redis) ist nicht angebunden.', ['gemeinsamer Rate-Limit-Speicher (Infrastruktur) für Mehrinstanzbetrieb']);
  return r;
}
