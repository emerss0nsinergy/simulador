import { BngError } from './errors.js';

/** Resultado esperado de la etapa Red de la migracion por caso: [estado, codigo, nota]. */
export const CASOS = {
  OK_ACTIVO: ['FOUND', null, null],
  OK_SUSPENDIDO: ['FOUND', null, 'corte=true'],
  OFFLINE: ['FOUND', null, 'en linea=false'],
  ETIQUETA_DISTINTA: ['FOUND', null, 'advertencia BNG_CONTRACT_LABEL_DIFFERS'],
  CON_VENCIMIENTO: ['BLOCKED', 'BNG_EXPIRES_SET', null],
  SN_DUPLICADO: ['AMBIGUOUS', 'SN_DUPLICATED_IN_BNG', null],
  ESTADO_ERROR: ['FOUND', null, 'state=error'],
  ESTADO_ADOPTED: ['FOUND', null, 'state=adopted'],
  NO_EN_BNG: ['NOT_FOUND', 'SN_NOT_IN_BNG', null],
};

// ── Utilidades puras ──────────────────────────────────────────────────────

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Elige un caso segun las proporciones del perfil (se normalizan; no hace falta que sumen 1). */
export function pickCaso(rng, casos) {
  const entries = Object.entries(casos).filter(([name, w]) => CASOS[name] && w > 0);
  if (!entries.length) throw new BngError(400, 'El perfil no tiene casos validos');
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [name, w] of entries) {
    r -= w;
    if (r < 0) return name;
  }
  return entries[entries.length - 1][0];
}

/** [INF] Velocidad a partir del nombre del plan de ISP-365; la subida es la mitad. Convencion del ERP: plan_<bajada>_<subida>. */
export function planFromName(nombre) {
  const m = /(\d{1,5})\s*(?:mbps|megas?|mb|m)\b/i.exec(String(nombre ?? ''));
  const down = m ? Number(m[1]) : 100;
  const up = Math.max(1, Math.round(down / 2));
  return { name: `plan_${down}_${up}`, down, up };
}

/** CSV con cabecera; admite comillas dobles y saltos de linea CRLF. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); if (row.some((v) => v !== '')) rows.push(row); }
  const [header, ...body] = rows;
  if (!header) return [];
  const keys = header.map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i]?.trim() === '' ? null : (r[i]?.trim() ?? null)])));
}

export function parseRows(text) {
  const t = text.trimStart();
  return t.startsWith('[') ? JSON.parse(t) : parseCsv(text);
}

export function syntheticRows(count, rng) {
  const plans = ['Plan 100 Megas', 'Plan 200 Megas', 'Plan 300 Megas'];
  return Array.from({ length: count }, (_, i) => {
    const tail = Math.floor(rng() * 0xffffffff).toString(16).toUpperCase().padStart(8, '0');
    return {
      contrato_id: String(900000 + i),
      contrato_numero: `SIM-${String(i + 1).padStart(6, '0')}`,
      estado: 'Activo',
      serial: null,
      serial_gpon: `HWTC${tail}`,
      plan: plans[i % plans.length],
    };
  });
}
