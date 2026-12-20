/* Team: Mitglieder und Einladungen (Rollen admin/editor/viewer/billing; der Inhaber „owner“ wird nie eingeladen).
   Berechtigung: Inhaber vergibt/entzieht alle Rollen außer owner, Admins nur editor/viewer/billing. Der Mandant kommt aus der Sitzung.
   Einladungen sind einmalig, 7 Tage gültig, nur als Hash gespeichert; der Link steht nur verschlüsselt in der Mail-Ausgangsbox (N12).
   Annahme nur durch den angemeldeten Benutzer mit bestätigter, zur Einladung passender Adresse (SECURITY-DEFINER-Funktion accept_invitation). */
import { randomToken, sha256, isEmail, normEmail } from '../core/security.mjs';
import { ApiError } from './identity.mjs';

/** Vertragsrolle „billing“ und „admin“ vergibt nur der Inhaber (Admins haben selbst keine Vertragsrechte und dürfen sich keine verschaffen). */
const GRANTABLE = { owner: ['admin', 'editor', 'viewer', 'billing'], admin: ['editor', 'viewer'] };
export const ROLE_NAMES = ['owner', 'admin', 'editor', 'viewer', 'billing'];
const MAX_MEMBERS = 10;

export function createTeam({ db, notify, audit }) {
  const T = (tid, fn) => db.withTenant(tid, fn);
  const mayGrant = (actorRole, role) => (GRANTABLE[actorRole] || []).includes(role);
  /** Benachrichtigungen zu Team-/Kontoänderungen: nie blockierend (ein Mailfehler darf die Änderung nicht verhindern), ohne sensible Daten. */
  const tenantName = (tid) => T(tid, async (c) => (await c.query('SELECT name FROM tenants')).rows[0]?.name || '');
  const userMail = async (uid) => (await db.system((c) => c.query('SELECT email, display_name FROM users WHERE id = $1', [uid]))).rows[0];
  const ROLE_DE = { owner: 'Inhaber', admin: 'Administrator', editor: 'Bearbeiter', viewer: 'Leser', billing: 'Abrechnung' };
  const tell = async (tenantId, userId, template, extra = {}) => { try { const u = await userMail(userId); if (u) await notify.send({ template, to: u.email, userId, tenantId, data: { name: u.display_name || '', tenant: await tenantName(tenantId), portal: notify.links.portal(), ...extra } }); } catch { /* Zusatzfunktion */ } };

  return {
    async members(tenantId) {
      return T(tenantId, async (c) => (await c.query(
        `SELECT m.user_id, m.role, m.created_at, u.email, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id ORDER BY m.created_at`)).rows
        .map((r) => ({ userId: r.user_id, role: r.role, email: r.email, name: r.display_name, since: r.created_at })));
    },
    async invitations(tenantId) {
      return T(tenantId, async (c) => (await c.query(
        `SELECT id, email, role, expires_at, created_at FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC`)).rows
        .map((r) => ({ id: r.id, email: r.email, role: r.role, expiresAt: r.expires_at, createdAt: r.created_at })));
    },

    async invite(tenantId, actor, { email, role }) {
      email = normEmail(email);
      if (!isEmail(email)) throw new ApiError(422, 'validierung', 'Bitte geben Sie eine gültige E-Mail-Adresse an.', { fields: { email: 'ungueltig' } });
      if (!ROLE_NAMES.includes(role) || role === 'owner') throw new ApiError(422, 'validierung', 'Ungültige Rolle.', { fields: { role: 'ungueltig' } });
      if (!mayGrant(actor.role, role)) throw new ApiError(403, 'rolle', 'Diese Rolle dürfen Sie nicht vergeben.');
      if (!actor.emailVerified) throw new ApiError(403, 'email_unbestaetigt', 'Bitte bestätigen Sie zuerst Ihre E-Mail-Adresse, bevor Sie Personen einladen.');
      const token = randomToken(32);
      const info = await T(tenantId, async (c) => {
        const n = Number((await c.query('SELECT (SELECT count(*) FROM memberships) + (SELECT count(*) FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()) AS n')).rows[0].n);
        if (n >= MAX_MEMBERS) throw new ApiError(409, 'limit', `Es sind höchstens ${MAX_MEMBERS} Teammitglieder und offene Einladungen möglich.`);
        const dup = (await c.query('SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1', [email])).rowCount;
        if (dup) throw new ApiError(409, 'bereits_mitglied', 'Diese Person gehört bereits zum Team.');
        const old = (await c.query(`SELECT role FROM invitations WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`, [email])).rows;
        if (old.some((o) => !mayGrant(actor.role, o.role))) throw new ApiError(409, 'einladung_offen', 'Für diese Adresse besteht bereits eine Einladung, die Sie nicht ersetzen dürfen.');
        await c.query(`UPDATE invitations SET revoked_at = now() WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL`, [email]);   // alte Einladung ungültig
        const id = (await c.query(`INSERT INTO invitations (tenant_id, email, role, token_hash, invited_by, expires_at) VALUES (app_tenant(), $1, $2, $3, $4, now() + interval '7 days') RETURNING id`,
          [email, role, sha256(token), actor.userId])).rows[0].id;
        const t = (await c.query('SELECT name FROM tenants')).rows[0];
        return { id, tenant: t.name };
      });
      await notify.send({ template: 'invitation', to: email, tenantId, data: { tenant: info.tenant, role, inviter: actor.name || '', link: notify.links.invite(token) } });
      await audit.log({ tenantId, actor: `user:${actor.userId}`, action: 'team.eingeladen', detail: { role } });   // keine Adresse im Audit-Log
      return { id: info.id, email, role };
    },
    async revokeInvitation(tenantId, actor, id) {
      const ok = await T(tenantId, async (c) => {
        const inv = (await c.query('SELECT role FROM invitations WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL', [id])).rows[0];
        if (!inv) return false;
        if (!mayGrant(actor.role, inv.role)) throw new ApiError(403, 'rolle', 'Diese Einladung dürfen Sie nicht widerrufen.');
        await c.query('UPDATE invitations SET revoked_at = now() WHERE id = $1', [id]); return true;
      });
      if (!ok) throw new ApiError(404, 'nicht_gefunden', 'Einladung nicht gefunden.');
      await audit.log({ tenantId, actor: `user:${actor.userId}`, action: 'team.einladung_widerrufen', detail: {} });
    },
    /** Annahme durch den angemeldeten Benutzer. */
    async accept(userId, token) {
      try {
        const r = await db.withUser(userId, async (c) => (await c.query('SELECT * FROM accept_invitation($1)', [sha256(String(token || ''))])).rows[0]);
        await audit.log({ tenantId: r.tenant_id, actor: `user:${userId}`, action: 'team.beigetreten', detail: { role: r.role } });
        try { for (const o of (await T(r.tenant_id, (c) => c.query("SELECT user_id FROM memberships WHERE role = 'owner'"))).rows) await tell(r.tenant_id, o.user_id, 'team_member_added', { role: ROLE_DE[r.role] || r.role }); } catch { /* Zusatzfunktion */ }
        return { tenantId: r.tenant_id, role: r.role };
      } catch (e) {
        if (e.code === 'TV002') throw new ApiError(400, 'token_ungueltig', 'Die Einladung ist ungültig, abgelaufen oder gehört zu einer anderen E-Mail-Adresse.');
        if (e.code === 'TV003') throw new ApiError(409, 'bereits_mitglied', 'Sie gehören bereits zu diesem Team.');
        if (e.code === 'TV001') throw new ApiError(403, 'email_unbestaetigt', 'Bitte bestätigen Sie zuerst Ihre E-Mail-Adresse.');
        throw e;
      }
    },

    /** Löschantrag (Löschkonzept): Der Inhaber beantragt die Löschung des Mandanten; die Löschung erfolgt frühestens nach 14 Tagen durch den Betreiber (Karenzfrist, Widerruf möglich). */
    async deletionStatus(tenantId) { return T(tenantId, async (c) => { const r = (await c.query('SELECT deletion_requested_at FROM tenants')).rows[0]; return { requestedAt: r.deletion_requested_at, earliestErasure: r.deletion_requested_at ? new Date(new Date(r.deletion_requested_at).getTime() + 14 * 86400e3) : null, graceDays: 14 }; }); },
    async requestDeletion(tenantId, actor) {
      const before = await this.deletionStatus(tenantId);
      await T(tenantId, async (c) => { await c.query('UPDATE tenants SET deletion_requested_at = coalesce(deletion_requested_at, now())'); await audit.log({ tenantId, actor: `user:${actor.userId}`, action: 'konto.loeschung_beantragt', detail: {}, tx: c }); });
      if (!before.requestedAt) await tell(tenantId, actor.userId, 'deletion_requested', { graceDays: 14 });
      return this.deletionStatus(tenantId);
    },
    async cancelDeletion(tenantId, actor) {
      await T(tenantId, async (c) => { await c.query('UPDATE tenants SET deletion_requested_at = NULL'); await audit.log({ tenantId, actor: `user:${actor.userId}`, action: 'konto.loeschung_widerrufen', detail: {}, tx: c }); });
      return this.deletionStatus(tenantId);
    },
    async setRole(tenantId, actor, userId, role) {
      if (!ROLE_NAMES.includes(role) || role === 'owner') throw new ApiError(422, 'validierung', 'Ungültige Rolle.', { fields: { role: 'ungueltig' } });
      if (!mayGrant(actor.role, role)) throw new ApiError(403, 'rolle', 'Diese Rolle dürfen Sie nicht vergeben.');
      await T(tenantId, async (c) => {
        const m = (await c.query('SELECT role FROM memberships WHERE user_id = $1 FOR UPDATE', [userId])).rows[0];
        if (!m) throw new ApiError(404, 'nicht_gefunden', 'Mitglied nicht gefunden.');
        if (m.role === 'owner' || !mayGrant(actor.role, m.role)) throw new ApiError(403, 'rolle', 'Die Rolle dieses Mitglieds dürfen Sie nicht ändern.');
        await c.query('UPDATE memberships SET role = $2 WHERE user_id = $1', [userId, role]);
        await audit.log({ tenantId, actor: `user:${actor.userId}`, action: 'team.rolle_geaendert', detail: { user: userId, role }, tx: c });   // N6: gleiche Transaktion
      });
      await tell(tenantId, userId, 'team_role_changed', { role: ROLE_DE[role] || role });
      return { ok: true };
    },
    async remove(tenantId, actor, userId) {
      await T(tenantId, async (c) => {
        const m = (await c.query('SELECT role FROM memberships WHERE user_id = $1 FOR UPDATE', [userId])).rows[0];
        if (!m) throw new ApiError(404, 'nicht_gefunden', 'Mitglied nicht gefunden.');
        if (m.role === 'owner') throw actor.role === 'owner' ? new ApiError(409, 'inhaber', 'Der Inhaber kann nicht entfernt werden.') : new ApiError(403, 'rolle', 'Dieses Mitglied dürfen Sie nicht entfernen.');
        const self = userId === actor.userId;
        if (!self && !mayGrant(actor.role, m.role)) throw new ApiError(403, 'rolle', 'Dieses Mitglied dürfen Sie nicht entfernen.');
        await c.query('DELETE FROM memberships WHERE user_id = $1', [userId]);
        await audit.log({ tenantId, actor: `user:${actor.userId}`, action: 'team.entfernt', detail: { user: userId }, tx: c });   // N6: gleiche Transaktion
      });
      if (userId !== actor.userId) await tell(tenantId, userId, 'team_member_removed');
      return { ok: true };
    },
  };
}
