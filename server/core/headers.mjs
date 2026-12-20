/* Sicherheits-Header für JSON-API-Antworten (keine HTML-Auslieferung): kein Sniffing, keine Einbettung, keine Referrer, in Produktion HSTS. */
export const apiSecurityHeaders = (production) => ({
  'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'cross-origin-resource-policy': 'same-site',
  ...(production ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
});
