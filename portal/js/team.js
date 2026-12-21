/* Team: Mitglieder, Rollen, Einladungen (nur Inhaber und Administratoren; der Server prüft jede Aktion erneut). */
import { pageHead, pillCls, h, clear, state, api, get, post, ApiError, can, role, ROLE_LABEL, banner, errorBox, textField, selectField, button, busy, toast, confirmDialog, loading, dt, selectTenant, errText } from './core.js';

const MAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
/** Rollen, die die eigene Rolle vergeben darf (Spiegel von GRANTABLE im Server). */
const grantable = () => (role() === 'owner' ? ['admin', 'editor', 'viewer', 'billing'] : role() === 'admin' ? ['editor', 'viewer', 'billing'] : []);
const ROLE_HELP = { admin: 'verwaltet Assistent, Telefonie und Team', editor: 'bearbeitet Entwürfe, veröffentlicht nicht', viewer: 'nur lesen', billing: 'Tarif und Abrechnung' };

export function team(refreshMe, navigate) {
  const root = h('main', { class: 'page tv-main', id: 'main', tabindex: '-1' }, pageHead('Team', can.manage ? 'Wer hat Zugriff auf diesen Mandanten, und mit welcher Rolle?' : null));
  if (!can.manage) {
    root.append(banner('info', h('p', { text: 'Das Team verwalten können nur Inhaber und Administratoren.' })), h('a', { class: 'textlink', href: '#/', text: 'Zur Übersicht' }));
    return root;
  }
  const host = h('div', { class: 'stack' }); root.append(host);
  const status = h('p', { class: 'sr', role: 'status', 'aria-live': 'polite' }); root.append(status);
  const say = (t) => { status.textContent = ''; setTimeout(() => { status.textContent = t; }, 30); };

  const run = async () => {
    clear(host).append(loading());
    let data;
    let sys = null;
    try { data = await get('/team/members'); sys = await get('/system/status').catch(() => null); } catch (e) { clear(host).append(errorBox(e, run)); return; }
    clear(host);
    const me = data.you.userId;
    const mine = grantable();
    const opts = (cur) => ['admin', 'editor', 'viewer', 'billing'].filter((r) => r === cur || mine.includes(r)).map((r) => [r, ROLE_LABEL[r] || r]);

    /* Mitglieder */
    const list = h('ul', { class: 'vlist', 'aria-label': 'Mitglieder' }, data.members.map((m) => {
      const self = m.userId === me, isOwner = m.role === 'owner';
      const canChange = !self && !isOwner && mine.includes(m.role);
      const label = `${m.name || m.email}${self ? ' (Sie)' : ''}`;
      const left = h('div', null, h('strong', { text: label }), h('p', { class: 'muted', text: `${m.email} · seit ${dt(m.since)}` }), !canChange && h('p', null, h('span', { class: pillCls(isOwner ? 'ok' : ''), text: ROLE_LABEL[m.role] || m.role })));
      const acts = h('div', { class: 'row row--tight' });
      if (canChange) {
        const sel = selectField({ label: `Rolle von ${m.name || m.email}`, value: m.role, options: opts(m.role) });
        const ok = button('Rolle übernehmen', { variant: 'secondary', sm: true, disabled: true });
        sel.input.addEventListener('change', () => { ok.disabled = sel.input.value === m.role; });
        ok.addEventListener('click', busy(ok, async () => {
          try { await api('PATCH', `/team/members/${m.userId}`, { body: { role: sel.input.value } }); toast(`Rolle geändert: ${ROLE_LABEL[sel.input.value]}.`); say('Rolle geändert.'); await run(); }
          catch (e) { toast(errText(e), 'err'); await run(); }
        }));
        const rm = button('Entfernen', { variant: 'ghost', sm: true });
        rm.setAttribute('aria-label', `${m.name || m.email} entfernen`);
        rm.addEventListener('click', async () => {
          if (!(await confirmDialog('Mitglied entfernen?', `${m.name || m.email} verliert sofort den Zugriff auf diesen Mandanten. Das Konto der Person bleibt bestehen.`, 'Entfernen', true))) { rm.focus(); return; }
          try { await api('DELETE', `/team/members/${m.userId}`); toast('Mitglied entfernt.'); say('Mitglied entfernt.'); await run(); host.querySelector('h2')?.focus(); }
          catch (e) { toast(errText(e), 'err'); await run(); }
        });
        left.append(sel.el); acts.append(ok, rm);
      } else if (self && !isOwner) {
        const leave = button('Team verlassen', { variant: 'ghost', sm: true });
        leave.addEventListener('click', async () => {
          if (!(await confirmDialog('Team verlassen?', 'Sie verlieren den Zugriff auf diesen Mandanten. Nur ein Inhaber oder Administrator kann Sie erneut einladen.', 'Verlassen', true))) { leave.focus(); return; }
          try {
            await api('DELETE', `/team/members/${me}`); toast('Sie haben das Team verlassen.');
            selectTenant(''); await refreshMe();
            if (state.me?.memberships?.length) navigate('#/'); else navigate('#/login');
          } catch (e) { toast(errText(e), 'err'); }
        });
        acts.append(leave);
      }
      return h('li', null, left, acts);
    }));
    const h2m = h('h2', { text: `Mitglieder (${data.members.length})`, tabindex: '-1' });
    host.append(h('section', { class: 'card', 'aria-labelledby': 'tm-h' }, (h2m.id = 'tm-h', h2m), list));

    /* Offene Einladungen */
    const inv = data.invitations;
    host.append(h('section', { class: 'card', 'aria-labelledby': 'ti-h' }, h('h2', { id: 'ti-h', text: `Offene Einladungen (${inv.length})` }),
      inv.length ? h('ul', { class: 'vlist' }, inv.map((i) => {
        const canRevoke = mine.includes(i.role);
        const b = canRevoke && button('Widerrufen', { variant: 'ghost', sm: true });
        if (b) { b.setAttribute('aria-label', `Einladung an ${i.email} widerrufen`); b.addEventListener('click', async () => {
          if (!(await confirmDialog('Einladung widerrufen?', `Der Link in der Einladung an ${i.email} funktioniert danach nicht mehr.`, 'Widerrufen', true))) { b.focus(); return; }
          try { await api('DELETE', `/team/invitations/${i.id}`); toast('Einladung widerrufen.'); say('Einladung widerrufen.'); await run(); } catch (e) { toast(errText(e), 'err'); await run(); }
        }); }
        return h('li', null, h('div', null, h('strong', { text: i.email }), h('p', { class: 'muted', text: `${ROLE_LABEL[i.role] || i.role} · gültig bis ${dt(i.expiresAt)}` })), b || null);
      })) : h('p', { class: 'muted', text: 'Keine offenen Einladungen.' })));

    /* Einladen */
    const email = textField({ label: 'E-Mail-Adresse der Person', type: 'email', autocomplete: 'off', name: 'invite-email' });
    const rs = selectField({ label: 'Rolle', value: mine[0] === 'admin' ? 'editor' : mine[0], options: mine.map((r) => [r, `${ROLE_LABEL[r]} – ${ROLE_HELP[r]}`]) });
    const res = h('div', { 'aria-live': 'polite' });
    const sub = button('Einladung vormerken', { type: 'submit' });
    const f = h('form', { class: 'stack', novalidate: true }, email.el, rs.el, sub, res);
    f.addEventListener('submit', busy(sub, async (ev) => {
      ev.preventDefault(); clear(res);
      const v = email.input.value.trim();
      if (!MAIL.test(v)) { email.setError('Bitte geben Sie eine gültige E-Mail-Adresse an.'); email.input.focus(); return; } email.setError('');
      try {
        await post('/team/invitations', { email: v, role: rs.input.value });
        email.input.value = '';
        await run();
        const again = document.getElementById('tm-res'); if (again) { clear(again).append(banner('ok', h('p', null, sys?.mail?.live ? [h('strong', { text: 'Die Einladung wurde versendet. ' }), 'Die Person erhält eine E-Mail mit dem Einladungslink; er ist 7 Tage gültig.'] : [h('strong', { text: 'Die Einladung wurde vorgemerkt. ' }), 'Solange bei Telvo noch kein E-Mail-Dienst angebunden ist, wird keine E-Mail versendet und die Person erhält den Link noch nicht; die Einladung ist 7 Tage gültig.']))); again.querySelector('p')?.setAttribute('tabindex', '-1'); }
        say('Die Einladung wurde vorgemerkt.');
      } catch (e) {
        if (e instanceof ApiError && e.status === 422 && e.details?.fields?.email) { email.setError(errText(e)); email.input.focus(); }
        else if (e instanceof ApiError && e.code === 'bereits_mitglied') { email.setError(errText(e)); email.input.focus(); }
        else res.append(errorBox(e));
      }
    }));
    host.append(h('section', { class: 'card', 'aria-labelledby': 'tn-h' }, h('h2', { id: 'tn-h', text: 'Person einladen' }),
      h('p', { class: 'muted', text: 'Die Einladung ist 7 Tage gültig und nur mit der eingeladenen E-Mail-Adresse (bestätigt) annehmbar. Es sind höchstens 10 Mitglieder und offene Einladungen möglich.' }), f, h('div', { id: 'tm-res', 'aria-live': 'polite' })));

    /* Rollenübersicht */
    host.append(h('section', { class: 'card' }, h('h2', { text: 'Was die Rollen dürfen' }), h('dl', { class: 'kv' },
      h('dt', { text: ROLE_LABEL.owner }), h('dd', { text: 'alles, auch Tarif und Team (nicht entfernbar)' }),
      h('dt', { text: ROLE_LABEL.admin }), h('dd', { text: 'Assistent bearbeiten und veröffentlichen, Telefonie, Team; Tarif nur ansehen' }),
      h('dt', { text: ROLE_LABEL.editor }), h('dd', { text: 'Entwürfe speichern; nicht veröffentlichen, pausieren oder Team verwalten; kein Tarif' }),
      h('dt', { text: ROLE_LABEL.viewer }), h('dd', { text: 'Konfiguration ansehen, nichts ändern; kein Tarif' }),
      h('dt', { text: ROLE_LABEL.billing }), h('dd', { text: 'Tarif wählen und kündigen; Assistent nur ansehen' }))));
  };
  run();
  return root;
}
