/* Styleguide-Interaktionen (nur Vorschau): Tabs, Segmented, Dialog/Sheet, Toast. */
(() => {
  document.querySelectorAll('[data-sg-tabs]').forEach((g) => g.addEventListener('click', (e) => { const b = e.target.closest('[role=tab]'); if (!b) return; g.querySelectorAll('[role=tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); }));
  document.querySelectorAll('[data-sg-seg]').forEach((g) => g.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; g.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }));
  document.querySelectorAll('[data-sg-dialog]').forEach((b) => b.addEventListener('click', () => document.getElementById(b.dataset.sgDialog).showModal()));
  document.querySelectorAll('[data-sg-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  document.querySelectorAll('[data-sg-toast]').forEach((b) => b.addEventListener('click', () => {
    const box = document.querySelector('[data-sg-toasts]'), t = document.createElement('div'); t.className = 'tv-toast';
    t.textContent = 'Einstellungen gespeichert.'; box.append(t); setTimeout(() => t.remove(), 3500);
  }));
})();
