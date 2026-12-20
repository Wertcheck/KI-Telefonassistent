/* Zusätzliche transaktionale Vorlagen (Onboarding-Status, Vertrag, Löschung, Team, Betreiberwarnungen) und Beispieldaten für die Vorschau.
   Regeln: keine Passwörter, Tokens, Rufnummern, Zahlungs- oder Gesprächsdaten im Text; Links nur über die Portal-Basis-URL (notify.links.*); neutrale, sachliche Sprache.
   Die Vorlagen werden in notify.mjs zu TEMPLATES zusammengeführt (bestehende Namen haben Vorrang). */
const sign = '\n\nIhr Telvo-Team';
const hello = (d) => `Guten Tag${d.name ? ' ' + d.name : ''},\n\n`;

export const EXTRA_TEMPLATES = {
  onboarding_started: (d) => ({ subject: 'Telvo: Die Einrichtung Ihres Assistenten wurde gestartet', body: `${hello(d)}die Einrichtung von „${d.assistant}“ läuft. Den aktuellen Stand sehen Sie jederzeit im Kundenportal unter „Einrichtung“. Wir melden uns, sobald etwas von Ihnen benötigt wird oder der Assistent zur Prüfung bereit ist.${d.portal ? `\n\n${d.portal}` : ''}${sign}` }),
  onboarding_blocked: (d) => ({ subject: 'Telvo: Die Einrichtung wartet auf eine Voraussetzung', body: `${hello(d)}die Einrichtung von „${d.assistant}“ ist angehalten, weil eine Voraussetzung noch fehlt:\n${d.message}\n\nSie müssen nichts tun, solange es sich um eine Voraussetzung auf unserer Seite handelt; die Einrichtung läuft danach automatisch weiter. Den Stand sehen Sie im Kundenportal.${d.portal ? `\n\n${d.portal}` : ''}${sign}` }),
  payment_problem: (d) => ({ subject: 'Telvo: Problem bei der Zahlung', body: `${hello(d)}bei der Zahlung für Ihren Telvo-Tarif ist ein Problem aufgetreten. Bitte prüfen Sie die Zahlungsangaben im Kundenportal unter „Tarif und Abo“. Einzelheiten zu Beträgen finden Sie dort, nicht in dieser Nachricht.${d.portal ? `\n\n${d.portal}` : ''}${sign}` }),
  subscription_canceled: (d) => ({ subject: 'Telvo: Ihre Kündigung ist eingegangen', body: `${hello(d)}wir haben Ihre Kündigung vermerkt.${d.until ? ` Ihr Tarif läuft bis ${d.until}.` : ''} Nach Vertragsende nimmt der Assistent keine Anrufe mehr an und die Rufnummer wird zurückgegeben. Sie können die Kündigung vorher im Kundenportal zurücknehmen.${d.portal ? `\n\n${d.portal}` : ''}${sign}` }),
  deletion_requested: (d) => ({ subject: 'Telvo: Löschung Ihres Kontos beantragt', body: `${hello(d)}für Ihr Telvo-Konto wurde die Löschung beantragt. Der Assistent nimmt ab sofort keine Anrufe mehr an. Nach einer Karenzzeit von ${d.graceDays || 14} Tagen werden Ihre Daten endgültig gelöscht. Bis dahin können Sie die Löschung im Kundenportal widerrufen. Waren Sie das nicht, melden Sie sich bitte umgehend und ändern Sie Ihr Passwort.${d.portal ? `\n\n${d.portal}` : ''}${sign}` }),
  deletion_executed: () => ({ subject: 'Telvo: Ihr Konto wurde gelöscht', body: `Guten Tag,\n\ndie Löschung Ihres Telvo-Kontos und der zugehörigen Daten wurde ausgeführt. Rufnummern wurden zurückgegeben. Gesetzlich erforderliche Nachweise bleiben nur im vorgeschriebenen Umfang erhalten.${sign}` }),
  team_member_added: (d) => ({ subject: `Telvo: Neues Teammitglied bei „${d.tenant}“`, body: `${hello(d)}ein neues Mitglied (Rolle: ${d.role}) ist Ihrem Team bei „${d.tenant}“ beigetreten. Die Mitglieder verwalten Sie im Kundenportal unter „Team“. Waren Sie das nicht, entfernen Sie die Person dort.${d.portal ? `\n\n${d.portal}` : ''}${sign}` }),
  team_role_changed: (d) => ({ subject: `Telvo: Ihre Rolle bei „${d.tenant}“ wurde geändert`, body: `${hello(d)}Ihre Rolle im Team „${d.tenant}“ ist jetzt: ${d.role}.${d.portal ? `\n\n${d.portal}` : ''}${sign}` }),
  team_member_removed: (d) => ({ subject: `Telvo: Zugang zu „${d.tenant}“ beendet`, body: `${hello(d)}Ihr Zugang zum Team „${d.tenant}“ wurde beendet. Ihr eigenes Konto bleibt bestehen.${sign}` }),
  pool_low: (d) => ({ subject: 'Telvo (Betrieb): Rufnummern-Pool fast leer', body: `Betriebshinweis:\n\nEs sind nur noch ${d.free} freie Rufnummern im Pool (Warnschwelle: ${d.threshold}). Bitte Nummern beim Anbieter einrichten und mit „scripts/operator.mjs pool-add“ aufnehmen. Neue Einrichtungen stoppen sonst im Status „wartet auf Voraussetzung“.\n\nDiese Warnung wird höchstens einmal am Tag gesendet.` }),
  test_mail: () => ({ subject: 'Telvo: Testnachricht', body: `Guten Tag,\n\ndies ist eine Testnachricht zur Prüfung des E-Mail-Versands.${sign}` }),
};

/** Beispieldaten für `scripts/operator.mjs mail-preview <vorlage>` und die Tests. Enthält bewusst keine echten Personen- oder Zugangsdaten. */
export const SAMPLE_DATA = {
  name: 'Erika Muster', assistant: 'Praxis Muster', tenant: 'Muster GmbH', role: 'Bearbeiter', inviter: 'Max Beispiel', title: 'Tarif aktualisiert', text: 'Ihr Tarif wurde angepasst.',
  message: 'Die Telefonie wird vom Anbieter noch nicht bereitgestellt.', simulated: false, subject: 'Neuigkeiten von Telvo', unsubscribe: 'https://portal.example.invalid/#/newsletter/unsubscribe?token=BEISPIEL',
  link: 'https://portal.example.invalid/#/verify?token=BEISPIEL', portal: 'https://portal.example.invalid/', until: '31.12.2026', graceDays: 14, free: 2, threshold: 3, mandant: 'Muster GmbH (Beispiel)', ereignis: 'evt-beispiel', gruende: 'Betrag weicht ab (Beispiel)', erwartet: 1000, erhalten: 900,
};
