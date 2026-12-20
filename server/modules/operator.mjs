/* Betreiberschritte (Telvo-intern). Läuft über eine EIGENE Datenbankverbindung mit der Rolle telvo_operator, die nur die operator_*-Funktionen ausführen darf
   (Migration 0004). Die Kunden-API (telvo_app) kann diese Schritte nicht ausführen – auch nicht bei einer Lücke im Anwendungscode, soweit es die Datenbank-Trigger abdecken (Assistent nur als Entwurf, Abo-Aktivierung nur mit Zahlungsweg, Provider „manuell", Löschzeitpunkt). Restrisiko: Provider „mock"/„checkout" lässt sich auf SQL-Ebene nicht von der Anwendung unterscheiden; „mock" ist deshalb in Produktion per Konfiguration verboten.
   Aufrufer: scripts/operator.mjs (Produktion) und – nur lokal/Test mit TELVO_DEV_OPERATOR=1 – die Dev-Endpunkte. */
import { ApiError } from './identity.mjs';
import { isUuid } from '../db/index.mjs';

const map = (e) => {
  if (e.code === 'TV001') return new ApiError(409, 'zustand', e.message.replace(/^.*?: ?/, '') || 'Zustandswechsel nicht zulässig.');
  if (e.code === 'TV002') return new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.');
  return e;
};
export function createOperator({ db }) {
  const need = (...ids) => { for (const i of ids) if (!isUuid(i)) throw new ApiError(422, 'validierung', 'Ungültige ID.'); };
  const run = async (sql, params) => { try { return (await db.system((c) => c.query(sql, params))).rows; } catch (e) { throw map(e); } };
  return {
    async confirmSubscription(tenantId, actor) { need(tenantId); const r = (await run('SELECT * FROM operator_confirm_subscription($1,$2)', [tenantId, actor]))[0]; return { subscription: { planId: r.plan_id, status: r.status, provider: 'manuell', simulated: false } }; },
    async activate(tenantId, assistantId, actor) { need(tenantId, assistantId); return { status: (await run('SELECT operator_activate_assistant($1,$2,$3) AS s', [tenantId, assistantId, actor]))[0].s }; },
    async reject(tenantId, assistantId, note, actor) { need(tenantId, assistantId); return { status: (await run('SELECT operator_reject_activation($1,$2,$3,$4) AS s', [tenantId, assistantId, note || '', actor]))[0].s }; },
    openRequests: () => run('SELECT * FROM operator_open_requests()'),
    dueErasures: () => run('SELECT * FROM operator_due_erasures()'),
    async erase(tenantId, actor) { need(tenantId); await run('SELECT operator_erase_tenant($1,$2)', [tenantId, actor]); return { ok: true }; },
  };
}
