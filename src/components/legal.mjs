/**
 * Rechtsseiten (Gerüste): Impressum, Datenschutz, AGB, AVV, KI & Aufzeichnung, Kontakt.
 * Alle Betreiberangaben stammen ausschließlich aus `config.operator` (site.config.mjs).
 * Fehlendes erscheint als „[PLATZHALTER: …]“ – es wird nichts erfunden und nichts als rechtlich geprüft ausgegeben.
 * Rechtsformabhängiges (Inhaber:in / Geschäftsführer:in, Registerzeile nur bei UG) steckt in `ROLES`, nicht in kopierten Texten.
 */
import { esc, button } from './ui.mjs';

export const PH_MARK = '[PLATZHALTER:';
export const PH = (text) => `<mark class="ph" data-placeholder>${PH_MARK} ${esc(text)}]</mark>`;
/** Wert oder Platzhalter. */
const V = (v, label) => (v ? esc(v) : PH(label));

export const ROLES = {
  einzelunternehmen: { id: 'einzelunternehmen', form: 'Einzelunternehmen', vertretung: 'Inhaber:in', nameLabel: 'Vor- und Nachname der Inhaberin/des Inhabers (ggf. mit Handelsname)', register: false, haftung: 'Die Inhaberin bzw. der Inhaber haftet persönlich.' },
  ug: { id: 'ug', form: 'Unternehmergesellschaft (haftungsbeschränkt)', vertretung: 'Geschäftsführer:in', nameLabel: 'Firma der UG inklusive „(haftungsbeschränkt)“', register: true, haftung: 'Die Haftung ist auf das Gesellschaftsvermögen beschränkt.' },
};
export const roleOf = (c) => ROLES[c.operator.rechtsform] || ROLES.einzelunternehmen;

const addr = (a) => (a?.street && a?.zip && a?.city ? `${esc(a.street)}<br>${esc(a.zip)} ${esc(a.city)}<br>Deutschland` : PH('ladungsfähige Anschrift (Straße, PLZ, Ort)'));
const mail = (v, label) => (v ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : PH(label));
export const operatorName = (c) => V(c.operator.name, roleOf(c).nameLabel);
const infoMail = (c) => mail(c.operator.email?.info, 'E-Mail-Adresse info@… (Allgemein)');
const serviceMail = (c) => mail(c.operator.email?.kundenservice, 'E-Mail-Adresse kundenservice@… (Kundenservice)');
const dsMail = (c) => { const d = c.operator.datenschutzKontakt; return d?.email ? `<a href="mailto:${esc(d.email)}">${esc(d.email)}</a>` : PH('Kontakt für Datenschutzanfragen (E-Mail)'); };
const link = (href, t) => `<a href="${href}">${t}</a>`;
const ul = (a) => `<ul>${a.map((x) => `<li>${x}</li>`).join('')}</ul>`;
const sec = (title, body) => `<section class="legal__sec"><h2 class="h4">${title}</h2>${body}</section>`;
const seq = (a) => a.map(([t, b]) => sec(t, b)).join('\n');

/** Anbieterblock, in allen Rechtstexten identisch (Quelle: operator). */
export const providerBlock = (c) => {
  const o = c.operator, r = roleOf(c);
  return `<p><strong>${operatorName(c)}</strong>${o.handelsname ? ` (${esc(o.handelsname)})` : ''}<br>
${r.form}<br>
${addr(o.anschrift)}</p>
<p>${r.vertretung}: ${V(o.vertretung, `Name der ${r.vertretung === 'Inhaber:in' ? 'Inhaberin/des Inhabers' : 'vertretungsberechtigten Geschäftsführung'}`)}</p>`;
};

/* ------------------------------------------------------------------------------------------------------------- */
const impressum = (c) => {
  const o = c.operator, r = roleOf(c);
  return {
    title: 'Impressum', desc: 'Anbieterkennzeichnung von Telvo (Entwurf).',
    body: seq([
      ['Angaben gemäß § 5 DDG', providerBlock(c)],
      ['Kontakt', `<p>E-Mail: ${infoMail(c)}<br>Kundenservice: ${serviceMail(c)}<br>Telefon: ${o.telefon ? `<a href="tel:${esc(o.telefon.tel)}">${esc(o.telefon.display)}</a>` : PH('Telefonnummer (falls als zweites Kommunikationsmittel angegeben)')}<br>Kontaktformular: ${link('/kontakt.html', 'zur Kontaktseite')}</p>`],
      ...(r.register ? [['Handelsregister', `<p>Registergericht: ${V(o.register?.gericht, 'Registergericht')}<br>Registernummer: ${V(o.register?.nummer, 'Handelsregisternummer (HRB …)')}</p>`]] : []),
      ['Umsatzsteuer-Identifikationsnummer', `<p>USt-IdNr. gemäß § 27a UStG: ${V(o.ustIdNr, 'USt-IdNr. oder Hinweis, dass keine vorhanden ist')}</p>`],
      ['Aufsichtsbehörde / Kammer', `<p>${V(o.aufsicht, 'zuständige Aufsichtsbehörde bzw. Kammer – oder Entfall, wenn nicht zutreffend')}</p>`],
      ['Verantwortlich für journalistisch-redaktionelle Inhalte (§ 18 Abs. 2 MStV)', o.verantwortlichMStV?.name ? `<p>${esc(o.verantwortlichMStV.name)}${o.verantwortlichMStV.anschrift ? `<br>${esc(o.verantwortlichMStV.anschrift)}` : ''}</p>` : `<p>${PH('Name und Anschrift der verantwortlichen Person – oder Entfall, falls keine redaktionellen Inhalte angeboten werden')}</p>`],
      ['Verbraucherstreitbeilegung', `<p>${PH('Erklärung zur Bereitschaft oder Nichtbereitschaft zur Teilnahme an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle (§ 36 VSBG)')}</p>`],
      ['Haftung für Inhalte und Links', `<p>${PH('rechtlich geprüfter Haftungshinweis für eigene Inhalte und verlinkte externe Seiten')}</p>`],
    ]),
  };
};

/* ------------------------------------------------------------------------------------------------------------- */
const datenschutz = (c) => {
  const o = c.operator;
  return {
    title: 'Datenschutzerklärung', desc: 'Informationen zur Verarbeitung personenbezogener Daten bei Telvo (Entwurf).',
    body: seq([
      ['1. Verantwortlicher', `${providerBlock(c)}<p>E-Mail: ${infoMail(c)}</p><p>Ansprechperson für Datenschutz: ${V(o.datenschutzKontakt?.name, 'Name der/des Datenschutzbeauftragten bzw. der Ansprechperson für Datenschutz (oder Hinweis, dass keine Benennungspflicht besteht)')}<br>Kontakt: ${dsMail(c)}</p>`],
      ['2. Überblick', `<p>Diese Erklärung informiert über die Verarbeitung personenbezogener Daten beim Besuch dieser Website, bei Kontaktaufnahme, beim Einrichtungs-Wizard, bei Testanrufen und bei der Nutzung des Kundenportals. Für Gesprächsdaten, die der Telvo-Telefonassistent im Auftrag von Kunden verarbeitet, ist der jeweilige Kunde Verantwortlicher; Telvo handelt dort als Auftragsverarbeiter (siehe ${link('/avv.html', 'Auftragsverarbeitungsvertrag')} und ${link('/ki-und-aufzeichnung.html', 'KI und Aufzeichnung')}).</p>`],
      ['3. Hosting und Server-Logfiles', `<p>Beim Aufruf der Website verarbeitet der Hosting-Anbieter technisch erforderliche Verbindungsdaten (z. B. IP-Adresse, Datum und Uhrzeit, aufgerufene Seite, Browsertyp). Hosting-Anbieter: ${PH('Name und Sitz des Hosting-Anbieters')}. Speicherdauer der Logfiles: ${PH('Speicherdauer')}. Rechtsgrundlage: Art. 6 Abs. 1 lit. f DSGVO (sicherer und stabiler Betrieb). ${PH('Rechtsgrundlage und Auftragsverarbeitung mit dem Hosting-Anbieter prüfen')}</p>`],
      ['4. Cookies und lokale Speicherung', `<p>Die Website setzt nach aktuellem Stand nur technisch notwendige Speicherung ein (z. B. Zwischenspeicherung von Eingaben im Einrichtungs-Wizard im Browser) und verwendet keine Tracking- oder Marketing-Dienste und keine Drittanbieter-Skripte. Im Kundenportal wird ein Sitzungscookie zur Anmeldung verwendet. Rechtsgrundlage: § 25 Abs. 2 TDDDG. ${PH('Bestätigung durch rechtliche Prüfung; Aktualisierung, sobald Dienste hinzukommen')}</p>`],
      ['5. Kontaktaufnahme', `<p>Bei Anfragen über das Kontaktformular oder per E-Mail verarbeiten wir die angegebenen Daten (z. B. Name, E-Mail, Telefon, Nachricht) zur Bearbeitung der Anfrage (Art. 6 Abs. 1 lit. b bzw. f DSGVO). Speicherdauer: ${PH('Löschfrist für Anfragen')}. Versandweg/Dienstleister: ${PH('E-Mail-/Formularanbieter')}.</p>`],
      ['6. Einrichtungs-Wizard und Übergabe ins Portal', `<p>Die im Wizard erfassten Angaben (Unternehmen, Ansprechpartner, E-Mail, Leistungen, Öffnungszeiten, Gesprächsverhalten) dienen der Einrichtung des Telefonassistenten (Art. 6 Abs. 1 lit. b DSGVO, vorvertragliche Maßnahmen). Sie werden zunächst nur im Browser (localStorage) gehalten. Erst mit „Weiter zur Registrierung“ und Ihrer Einwilligung werden sie anonym an den Telvo-Server übergeben und dort kurz zwischengespeichert: Der Server speichert die normalisierten Angaben und nur einen Hash des einmaligen Übergabe-Tokens; die Angaben sind 2 Stunden gültig, nur einmal im Portal einlösbar und werden danach bzw. nach Ablauf gelöscht. Dokumente werden im Wizard nicht übertragen; sie werden nach der Registrierung im Portal hochgeladen. ${PH('Rechtsgrundlage, Löschfristen, Serverstandort/Hosting und Empfänger der Übergabedaten verbindlich festlegen und rechtlich prüfen (Entwurf, nicht geprüft)')}</p>`],
      ['7. Testanruf (Rückruf-Dienst)', `<p>Für einen Testanruf verarbeiten wir Ihre Telefonnummer, das gewählte Szenario und Ihre Einwilligung samt Textversion und Zeitpunkt (Art. 6 Abs. 1 lit. a DSGVO). Der Anruf wird von einer KI geführt; der Hinweis erfolgt zu Beginn des Gesprächs. Das Gespräch wird nicht aufgezeichnet. Telefonie-Dienstleister: ${PH('Telefonie-Anbieter, Sitz, Drittlandbezug')}. Speicherdauer: ${PH('Löschfrist für Rückruf-Anfragen')}.</p>`],
      ['8. Kundenkonto und Kundenportal', `<p>Für Registrierung, Anmeldung, Einrichtung und Verwaltung verarbeiten wir Stammdaten (Name, E-Mail, Unternehmen), Konto- und Protokolldaten sowie Einwilligungsnachweise (Art. 6 Abs. 1 lit. b, c, f DSGVO). Newsletter nur mit Einwilligung im Double-Opt-in-Verfahren (Art. 6 Abs. 1 lit. a DSGVO, § 7 UWG); Abmeldung jederzeit möglich. Speicherdauer nach Vertragsende: ${PH('Aufbewahrungs- und Löschfristen')}.</p>`],
      ['9. Zahlungsabwicklung', `<p>${PH('Zahlungsanbieter, verarbeitete Daten, Rechtsgrundlage – erst auszufüllen, wenn ein Anbieter vertraglich gewählt ist; bis dahin findet keine Zahlungsabwicklung statt')}</p>`],
      ['10. Empfänger und Dienstleister', `<p>Wir setzen Dienstleister ein, soweit dies zur Leistungserbringung erforderlich ist (z. B. Hosting, Telefonie, KI-Sprachverarbeitung, E-Mail-Versand). Liste: ${PH('vollständige Liste der Empfänger/Auftragsverarbeiter mit Sitz und Zweck')}.</p>`],
      ['11. Übermittlung in Drittländer', `<p>${PH('Angaben zu Übermittlungen außerhalb der EU/des EWR, Garantien (z. B. Standardvertragsklauseln) – oder Hinweis, dass keine stattfinden')}</p>`],
      ['12. Speicherdauer', `<p>Wir speichern personenbezogene Daten nur so lange, wie es für den jeweiligen Zweck erforderlich ist oder gesetzliche Aufbewahrungspflichten bestehen. ${PH('konkrete Speicherfristen je Datenkategorie')}</p>`],
      ['13. Ihre Rechte', `<p>Sie haben das Recht auf Auskunft (Art. 15), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18), Datenübertragbarkeit (Art. 20) und Widerspruch (Art. 21 DSGVO). Erteilte Einwilligungen können Sie jederzeit mit Wirkung für die Zukunft widerrufen. Anfragen richten Sie an ${dsMail(c)}.</p>`],
      ['14. Beschwerderecht', `<p>Sie können sich bei einer Datenschutz-Aufsichtsbehörde beschweren. Zuständige Behörde: ${PH('zuständige Landesdatenschutzbehörde mit Anschrift')}.</p>`],
      ['15. Pflicht zur Bereitstellung, automatisierte Entscheidungen', `<p>${PH('Angaben, ob Daten vertraglich oder gesetzlich erforderlich sind, und Hinweis zu automatisierten Entscheidungen/Profiling (Art. 13 Abs. 2 lit. f DSGVO)')}</p>`],
      ['16. Änderungen', `<p>Diese Erklärung wird bei Änderungen der Verarbeitung oder der Rechtslage angepasst. Maßgeblich ist die auf dieser Seite angezeigte Textversion.</p>`],
    ]),
  };
};

/* ------------------------------------------------------------------------------------------------------------- */
const agb = (c) => {
  const r = roleOf(c);
  return {
    title: 'Allgemeine Geschäftsbedingungen', desc: 'Allgemeine Geschäftsbedingungen für Telvo (Entwurf).',
    body: seq([
      ['1. Geltungsbereich und Anbieter', `<p>Diese Bedingungen gelten für Verträge über die Nutzung von Telvo (KI-Telefonassistent, Kundenportal und zugehörige Leistungen) zwischen dem Anbieter und dem Kunden.</p>${providerBlock(c)}<p>${PH('Festlegung, ob sich das Angebot ausschließlich an Unternehmer (B2B) oder auch an Verbraucher richtet')}</p>`],
      ['2. Vertragsgegenstand', `<p>Bereitstellung eines KI-gestützten Telefonassistenten nach dem gewählten Paket. Leistungsumfang und Pakete ergeben sich aus der jeweils gültigen Leistungsbeschreibung und Preisübersicht auf der Website. ${PH('verbindliche Leistungsbeschreibung, Inklusivvolumen, Abgrenzung zu Zusatzleistungen')}</p>`],
      ['3. Vertragsschluss', `<p>${PH('Ablauf des Vertragsschlusses (Angebot, Annahme, Bestätigung); bei Zahlungspflicht Button-Lösung nach § 312j BGB, falls Verbraucher angesprochen werden')} Die Tarifwahl auf der Website ist derzeit eine Anfrage bzw. Vormerkung und kein Vertragsschluss.</p>`],
      ['4. Preise und Zahlung', `<p>Es gelten die zum Vertragsschluss vereinbarten Preise. Telefonie- und KI-Nutzungskosten über das Inklusivvolumen sowie Drittsystemkosten können zusätzlich anfallen. ${PH('Zahlungsarten, Fälligkeit, Rechnungsstellung, Umsatzsteuer, Verzug')}</p>`],
      ['5. Laufzeit und Kündigung', `<p>${PH('Vertragslaufzeit, Verlängerung, Kündigungsfristen, außerordentliche Kündigung')}</p>`],
      ['6. Mitwirkung und Pflichten des Kunden', ul(['Der Kunde stellt zutreffende Angaben und Inhalte für die Einrichtung bereit und prüft den Assistenten vor dem Livegang.', 'Der Kunde ist dafür verantwortlich, dass der Einsatz in seinem Unternehmen rechtmäßig ist, insbesondere Hinweispflichten gegenüber Anrufenden (KI-Kennzeichnung, ggf. Aufzeichnung) und besondere Berufs- und Geheimhaltungspflichten.', 'Rufumleitungen und Rufnummern richtet der Kunde bei seinem Telefonanbieter ein.', PH('weitere Mitwirkungspflichten, unzulässige Nutzung')])],
      ['7. Verfügbarkeit und Leistungsstörungen', `<p>${PH('Verfügbarkeit, Wartung, Service-Level (falls vereinbart), Umgang mit Störungen bei Drittanbietern')}</p>`],
      ['8. Nutzungsrechte und Inhalte', `<p>${PH('Nutzungsrechte an Software, Rechte an vom Kunden bereitgestellten Inhalten, Rechte an Ergebnissen')}</p>`],
      ['9. Datenschutz und Auftragsverarbeitung', `<p>Soweit Telvo personenbezogene Daten im Auftrag des Kunden verarbeitet, gilt der ${link('/avv.html', 'Auftragsverarbeitungsvertrag')}. Weitere Informationen: ${link('/datenschutz.html', 'Datenschutzerklärung')}.</p>`],
      ['10. Haftung', `<p>${PH('Haftungsregelung (Vorsatz, grobe Fahrlässigkeit, wesentliche Vertragspflichten, Haftungsobergrenzen, Haftung für KI-generierte Antworten)')} ${r.haftung}</p>`],
      ['11. Widerrufsrecht', `<p>${PH('Widerrufsbelehrung – nur erforderlich, falls Verbraucher Vertragspartner sein können')}</p>`],
      ['12. Änderung der Bedingungen, Rechtsnachfolge', `<p>${PH('Änderungsklausel; Regelung zur Übertragung des Vertrags auf einen Rechtsnachfolger, insbesondere beim Wechsel der Rechtsform – Zustimmung bzw. Information der Bestandskunden')}</p>`],
      ['13. Schlussbestimmungen', `<p>${PH('anwendbares Recht, Gerichtsstand, salvatorische Klausel, Textform')}</p>`],
    ]),
  };
};

/* ------------------------------------------------------------------------------------------------------------- */
const avv = (c) => {
  const subRow = (k) => `<tr><td>${k}</td><td>${PH('Unterauftragnehmer (Name, Sitz)')}</td><td>${PH('Leistung / Daten')}</td><td>${PH('Verarbeitungsort / Drittland-Garantie')}</td></tr>`;
  return {
    title: 'Auftragsverarbeitungsvertrag (AVV)', desc: 'Gerüst eines Auftragsverarbeitungsvertrags nach Art. 28 DSGVO für Telvo-Kunden (Entwurf).',
    body: seq([
      ['Hinweis', `<p>Dies ist ein Gerüst nach Art. 28 DSGVO mit Platzhaltern. Der Vertrag wird erst wirksam, wenn er fachlich geprüft, vollständig ausgefüllt und mit dem Kunden geschlossen ist. Die Anlagen (Unterauftragnehmer, technische und organisatorische Maßnahmen) sind noch nicht ausgefüllt.</p>`],
      ['Parteien', `<p><strong>Verantwortlicher:</strong> der Kunde ${PH('Kundendaten werden beim Vertragsschluss eingesetzt')}</p><p><strong>Auftragsverarbeiter:</strong></p>${providerBlock(c)}`],
      ['1. Gegenstand und Dauer', `<p>Der Auftragsverarbeiter betreibt für den Verantwortlichen einen KI-Telefonassistenten, der eingehende Anrufe entgegennimmt, Anliegen erfasst und an den Verantwortlichen weitergibt. Die Dauer entspricht der Laufzeit des Hauptvertrags. ${PH('Verweis auf Hauptvertrag und Laufzeit')}</p>`],
      ['2. Art und Zweck der Verarbeitung', `<p>Entgegennahme und Verarbeitung von Telefongesprächen (Sprache, Transkription), Erfassung und Weitergabe von Anliegen, Terminwünschen und Kontaktdaten, Bereitstellung des Kundenportals. ${PH('abschließende Beschreibung der Verarbeitungstätigkeiten')}</p>`],
      ['3. Art der Daten und Kreis der Betroffenen', `<p>Daten: Telefonnummer, Stimme/Gesprächsinhalt, Transkript, Name, Anliegen, Termin- und Kontaktangaben; Konto- und Nutzungsdaten der Mitarbeitenden des Verantwortlichen. Betroffene: Anrufende, Kunden und Interessenten des Verantwortlichen, dessen Mitarbeitende. ${PH('besondere Kategorien (Art. 9 DSGVO) je nach Branche, z. B. Gesundheitsdaten – Prüfung und ggf. Ausschluss')}</p>`],
      ['4. Weisungen', `<p>Die Verarbeitung erfolgt ausschließlich auf dokumentierte Weisung des Verantwortlichen, einschließlich der Konfiguration des Assistenten. Der Auftragsverarbeiter weist auf Weisungen hin, die er für rechtswidrig hält.</p>`],
      ['5. Vertraulichkeit', `<p>Zur Verarbeitung befugte Personen sind zur Vertraulichkeit verpflichtet. ${PH('Verpflichtungsverfahren; bei Berufsgeheimnisträgern ggf. zusätzliche Verpflichtung nach § 203 StGB')}</p>`],
      ['6. Technische und organisatorische Maßnahmen (Art. 32 DSGVO)', `<p>Die Maßnahmen sind in Anlage 1 beschrieben. ${PH('Anlage 1: TOMs (Zutritts-, Zugangs-, Zugriffs-, Weitergabe-, Eingabe-, Auftrags-, Verfügbarkeitskontrolle, Trennungsgebot, Pseudonymisierung/Verschlüsselung)')}</p>`],
      ['7. Unterauftragsverarbeiter', `<p>Der Verantwortliche erteilt die ${PH('allgemeine oder gesonderte')} Genehmigung zum Einsatz von Unterauftragsverarbeitern gemäß Anlage 2. Änderungen werden mit Frist angekündigt; ein Widerspruchsrecht besteht. ${PH('Frist und Verfahren')}</p>
<div class="legal__table"><table><thead><tr><th scope="col">Bereich</th><th scope="col">Unterauftragnehmer</th><th scope="col">Leistung</th><th scope="col">Ort / Garantien</th></tr></thead><tbody>${['Telefonie', 'KI-Modell / Sprachverarbeitung', 'Hosting', 'E-Mail-Versand', 'Zahlungsabwicklung'].map(subRow).join('')}</tbody></table></div>`],
      ['8. Unterstützung bei Betroffenenrechten', `<p>Der Auftragsverarbeiter unterstützt den Verantwortlichen bei Anträgen Betroffener (Art. 12–22 DSGVO) im Rahmen seiner Möglichkeiten. ${PH('Verfahren, Fristen, Kostenregelung')}</p>`],
      ['9. Meldung von Verletzungen', `<p>Verletzungen des Schutzes personenbezogener Daten meldet der Auftragsverarbeiter unverzüglich. ${PH('Meldefrist und Meldeweg')}</p>`],
      ['10. Löschung und Rückgabe', `<p>Nach Ende der Leistung werden die Daten nach Wahl des Verantwortlichen gelöscht oder zurückgegeben, soweit keine gesetzliche Aufbewahrungspflicht besteht. ${PH('Fristen, Format der Rückgabe')}</p>`],
      ['11. Nachweise und Kontrollen', `<p>Der Auftragsverarbeiter stellt die erforderlichen Informationen zum Nachweis der Pflichten bereit und ermöglicht Überprüfungen. ${PH('Umfang, Anmeldefrist, Kosten')}</p>`],
      ['12. Drittlandübermittlung', `<p>${PH('Angaben zu Übermittlungen in Drittländer und Garantien oder Ausschluss')}</p>`],
      ['13. Haftung und Schlussbestimmungen', `<p>${PH('Haftung, Rangfolge zum Hauptvertrag, anwendbares Recht, Rechtsnachfolge beim Wechsel der Rechtsform des Auftragsverarbeiters')}</p>`],
    ]),
  };
};

/* ------------------------------------------------------------------------------------------------------------- */
const ki = (c) => ({
  title: 'KI-Einsatz und Aufzeichnung', desc: 'Informationen zum KI-Einsatz, zur Anruf-Transparenz, zu Aufzeichnung und Transkription bei Telvo (Entwurf).',
  body: seq([
    ['1. Sie sprechen mit einer KI', `<p>Telvo setzt einen KI-gestützten Telefonassistenten ein. Anrufende werden zu Beginn des Gesprächs darüber informiert, dass sie mit einem digitalen Assistenten sprechen. In den Beispielgesprächen auf der Website meldet sich der Assistent entsprechend. Die Begrüßung legt der Kunde bei der Einrichtung fest; Telvo empfiehlt, die KI immer klar zu kennzeichnen.</p>`],
    ['2. Was der Assistent tut – und was nicht', `<p>Der Assistent nimmt Anrufe an, beantwortet Fragen anhand des vom Kunden hinterlegten Wissens, erfasst Anliegen und Terminwünsche und leitet sie weiter. Bei Unsicherheit erfindet er keine Antworten, sondern nimmt das Anliegen auf und veranlasst je nach Einrichtung einen Rückruf. Er erbringt keine Rechtsberatung und keine medizinische Beratung.</p>`],
    ['3. Aufzeichnung und Transkription', `<p>Gespräche werden standardmäßig nicht aufgezeichnet. Für die Bearbeitung eines Anrufs kann Sprache in Text umgewandelt (transkribiert) und das Anliegen strukturiert gespeichert werden. Würde eine Aufzeichnung eingerichtet, wären ein Hinweis an die Anrufenden und eine Rechtsgrundlage (z. B. Einwilligung) erforderlich; ${PH('Ausgestaltung des Einwilligungs- und Hinweisverfahrens, § 201 StGB und TKG/TDDDG geprüft')}.</p>`],
    ['4. Einwilligung', `<p>Beim Testanruf holt Telvo vorab die Einwilligung der angerufenen Person ein; Version und Zeitpunkt werden nachweisbar gespeichert. Für den Einsatz beim Kunden gilt: ${PH('Einwilligungs-/Hinweistext für Anrufende des Kunden, rechtlich geprüft')}</p>`],
    ['5. Speicherdauer', `<p>Speicherdauer von Transkripten, Anliegen und Metadaten: ${PH('Speicherdauer je Datenart')}. Löschung auf Anfrage des Kunden bzw. der betroffenen Person ist vorgesehen; Details in der ${link('/datenschutz.html', 'Datenschutzerklärung')} und im ${link('/avv.html', 'Auftragsverarbeitungsvertrag')}.</p>`],
    ['6. Besondere Branchen und Berufsgeheimnisträger', `<p>Für Arztpraxen (Gesundheitsdaten, Art. 9 DSGVO), Kanzleien und andere Berufsgeheimnisträger (§ 203 StGB) gelten besondere Anforderungen. Ob und unter welchen Auflagen Telvo dort eingesetzt werden darf, muss vor dem Einsatz geprüft werden. ${PH('Ergebnis der rechtlichen Prüfung und ggf. Auflagen oder Ausschluss')}</p>`],
    ['7. Verantwortung des Kunden', `<p>Der Kunde ist dafür verantwortlich, dass der Einsatz des Assistenten in seinem Unternehmen rechtmäßig ist. Telvo stellt dafür die technischen Voraussetzungen bereit (z. B. KI-Hinweis in der Begrüßung), ersetzt aber keine rechtliche Prüfung.</p>`],
  ]),
});

/* ------------------------------------------------------------------------------------------------------------- */
const kontakt = (c) => {
  const o = c.operator;
  return {
    title: 'Kontakt', desc: 'So erreichen Sie Telvo: Kontaktformular, Rückruf, E-Mail und Kundenservice.', indexable: true, wide: true,
    body: `<div class="legal__contact">
${sec('Anfrage senden', `<p>Schreiben Sie uns, wir melden uns bei Ihnen.</p><p>${button({ label: 'Nachricht schreiben', variant: 'primary', ic: 'mail', attrs: 'data-open-contact="kontakt"' })}</p>`)}
${sec('Testanruf', `<p>Lassen Sie sich von unserem KI-Telefonassistenten zu einem Testanruf zurückrufen.</p><p>${button({ label: 'Jetzt Anruf erhalten', variant: 'secondary', ic: 'phone', attrs: 'data-open-callback' })}</p>`)}
${sec('E-Mail und Kundenservice', `<p>Allgemeine Anfragen: ${infoMail(c)}<br>Kundenservice für bestehende Kunden: ${serviceMail(c)}${o.telefon ? `<br>Telefon: <a href="tel:${esc(o.telefon.tel)}">${esc(o.telefon.display)}</a>` : ''}</p><p>Bestehende Kunden melden sich im Kundenportal an${c.portalUrl ? '' : ', sobald es verfügbar ist'}.</p>`)}
${sec('Einrichtung starten', `<p>${button({ label: 'Jetzt einrichten', href: '/einrichtung.html', variant: 'secondary' })}</p>`)}
${sec('Anbieter', `${providerBlock(c)}<p>Weitere Angaben im ${link('/impressum.html', 'Impressum')}.</p>`)}
</div>`,
  };
};

export const LEGAL_PAGES = {
  impressum: { file: 'impressum.html', build: impressum },
  datenschutz: { file: 'datenschutz.html', build: datenschutz },
  agb: { file: 'agb.html', build: agb },
  avv: { file: 'avv.html', build: avv },
  'ki-und-aufzeichnung': { file: 'ki-und-aufzeichnung.html', build: ki },
  kontakt: { file: 'kontakt.html', build: kontakt },
};

/** Statusblock: erscheint, solange nicht freigegeben ODER noch Platzhalter offen sind (nie eine unfertige Fassung als Endfassung). */
export const statusBlock = (c, placeholders) => {
  const o = c.operator;
  if (o.rechtstexteFreigegeben && placeholders === 0) return '';
  const why = !o.rechtstexteFreigegeben ? 'Die Freigabe der Rechtstexte steht aus.' : `Die Freigabe ist gesetzt, aber ${placeholders} Platzhalter sind noch offen – der Text bleibt ein Entwurf.`;
  return `<div class="legal__status" role="note" data-legal-draft><strong>Entwurf – rechtlich nicht geprüft – nicht freigegeben</strong><p>${why} Dieser Text ist ein Gerüst aus üblichen Pflichtabschnitten; er enthält ${placeholders} offene Platzhalter und ist kein Rechtsrat. Er darf nicht als verbindliche Fassung verwendet werden.</p></div>`;
};

/** Gesamte Seite (innerer Inhalt von <main>). Liefert zusätzlich die Zahl offener Platzhalter. */
export const renderLegal = (c, key) => {
  const def = LEGAL_PAGES[key];
  const p = def.build(c);
  const count = (p.body.match(/data-placeholder/g) || []).length;
  const o = c.operator;
  const html = `<main id="main" class="legal container${p.wide ? ' legal--wide' : ''}">
  <h1 class="h1">${p.title}</h1>
  ${statusBlock(c, count)}
  ${p.body}
  <p class="legal__meta">Textversion ${esc(o.textVersion || '–')} · gültig ab ${o.gueltigAb ? esc(o.gueltigAb) : PH('Datum')} · Rechtsform des Betreibers: ${esc(roleOf(c).form)}</p>
  <p><a class="backlink" href="/">← Zurück zur Startseite</a></p></main>`;
  return { html, count, title: p.title, desc: p.desc, indexable: !!p.indexable, file: def.file };
};
