#!/usr/bin/env node
/* Zeigt, welche externen Integrationen tatsächlich aktiv, vorbereitet oder simuliert sind und was fehlt (ohne Geheimnisse). Nutzt dieselbe Konfiguration wie der Server. */
import { loadConfig } from '../server/config.mjs';
import { integrationReport } from '../server/integrations.mjs';
let cfg; try { cfg = loadConfig(process.env); } catch (e) { console.error('Konfiguration ungültig:', e.message); process.exit(1); }
for (const i of integrationReport(cfg)) console.log(`${i.id.padEnd(24)} ${i.level.padEnd(12)} ${i.detail}${i.missing.length ? `\n${' '.repeat(37)}fehlt: ${i.missing.join(', ')}` : ''}`);
