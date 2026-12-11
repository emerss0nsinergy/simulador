import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pool, tx } from './db.js';
import * as store from './store.js';
import * as clock from './clock.js';
import { BngError } from './errors.js';
import { normalizeGponSn } from './sn.js';
import { PON_POOL, cvlanFor, networkFor, parsePon, portsFor, serviceId } from './rules.js';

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

// ── Carga de insumos ──────────────────────────────────────────────────────

export async function loadProfile(name) {
  if (!/^[\w-]+$/.test(name)) throw new BngError(400, 'Nombre de perfil invalido');
  try {
    return JSON.parse(await readFile(new URL(`../perfiles/${name}.json`, import.meta.url), 'utf8'));
  } catch {
    throw new BngError(404, `No existe el perfil '${name}'`);
  }
}

export async function loadFile(file) {
  const resolved = path.resolve(process.cwd(), file);
  let text;
  try {
    text = await readFile(resolved, 'utf8');
  } catch {
    throw new BngError(404, `No se pudo leer el archivo '${file}'`);
  }
  return { rows: parseRows(text), huella: createHash('sha1').update(text).digest('hex').slice(0, 12) };
}

// ── Siembra ───────────────────────────────────────────────────────────────

const oltNameFor = (opOltId) => `SIM-OLT-${String(opOltId).padStart(2, '0')}`;

/**
 * Reemplaza el escenario: crea un servicio por contrato segun el caso que el perfil le asigne y guarda el
 * resultado esperado de la migracion. Determinista: mismo archivo + perfil + semilla = mismo escenario.
 */
export async function sembrar({ filas, perfil, semilla, origen, huella = null }) {
  const rng = mulberry32(semilla);
  const created = clock.now();

  // Un contrato = un SN valido (el primero). Contratos sin SN valido no entran al BNG ni a los casos.
  const contracts = [];
  const seenContracts = new Set();
  let sinSn = 0;
  for (const raw of [...filas].sort((a, b) => String(a.contrato_numero).localeCompare(String(b.contrato_numero)))) {
    const numero = String(raw.contrato_numero ?? raw.contrato_id ?? '').trim();
    if (!numero || seenContracts.has(numero)) continue;
    const sn = [raw.serial_gpon, raw.serial].map((s) => normalizeGponSn(s ?? '')).find(Boolean);
    if (!sn) { sinSn++; continue; }
    seenContracts.add(numero);
    contracts.push({ ...raw, numero, sn });
  }

  return tx(async (c) => {
    await store.resetScenario(c);

    // OLT: las que ISP-365 menciona (op_olt_id) mas las por defecto.
    for (const id of new Set(contracts.map((x) => x.op_olt_id).filter(Boolean))) {
      await store.ensureOlt(c, store.oltDefaults(Number(id)));
    }
    await store.ensureDefaults(c);
    const writable = (await c.query("SELECT name FROM olts WHERE NOT readonly AND NOT operator AND up ORDER BY name")).rows.map((r) => r.name);

    const used = new Map();
    const cursor = new Map();
    const ponName = (idx) => `0/${Math.floor(idx / 16)}/${idx % 16}`;
    const tryPon = (olt, pon, preferred) => {
      const key = `${olt}|${pon}`;
      const set = used.get(key) ?? used.set(key, new Set()).get(key);
      let id = preferred != null && preferred < PON_POOL && !set.has(preferred) ? preferred : null;
      for (let i = 0; id === null && i < PON_POOL; i++) if (!set.has(i)) id = i;
      if (id === null) return null;
      set.add(id);
      return { pon, ontId: id };
    };
    const place = (olt, preferredPon, preferredOnt) => {
      if (preferredPon && parsePon(preferredPon)) {
        const hit = tryPon(olt, preferredPon, preferredOnt);
        if (hit) return hit;
      }
      for (let idx = cursor.get(olt) ?? 0; ; idx++) {
        const hit = tryPon(olt, ponName(idx), null);
        if (hit) { cursor.set(olt, idx); return hit; }
      }
    };

    const planned = [];
    const bySn = new Map();
    const cases = [];
    const conteos = {};
    let rr = 0;
    for (const x of contracts) {
      let caso = pickCaso(rng, perfil.casos);
      const olt = x.op_olt_id ? oltNameFor(x.op_olt_id) : writable[rr++ % writable.length];
      const ont = x.olt_onu_id != null && Number.isInteger(Number(x.olt_onu_id)) ? Number(x.olt_onu_id) : null;
      const fsp = x.ont_fsp ? String(x.ont_fsp).replace(/\s/g, '') : null;

      let primary = null;
      if (caso !== 'NO_EN_BNG') {
        const alreadyHere = bySn.get(x.sn);
        if (alreadyHere) primary = alreadyHere; // dos contratos con el mismo SN en ISP-365: un solo servicio
        else {
          const at = place(olt, fsp, ont);
          primary = { sn: x.sn, olt, ...at, contract: x.numero, plan: planFromName(x.plan), caso, salt: '' };
          if (caso === 'SN_DUPLICADO') {
            const other = writable.find((n) => n !== olt);
            if (other) planned.push({ sn: x.sn, olt: other, ...place(other, null, null), contract: x.numero, plan: primary.plan, caso, salt: 'dup' });
            else { caso = 'OK_ACTIVO'; primary.caso = caso; }
          }
          bySn.set(x.sn, primary);
          planned.push(primary);
        }
      }
      conteos[caso] = (conteos[caso] ?? 0) + 1;
      const [status, code, note] = CASOS[caso];
      cases.push({
        contrato_numero: x.numero, contrato_id: x.contrato_id ?? null, sn: x.sn, caso,
        esperado_status: status, esperado_code: code, esperado_note: note,
        service_id: primary ? serviceId(primary.sn, primary.salt) : null,
      });
    }

    // PON (red /24 por puerto) y planes.
    const pons = new Map((await c.query('SELECT * FROM pons')).rows.map((p) => [`${p.olt}|${p.port}`, p]));
    let nextIndex = (await c.query('SELECT COALESCE(MAX(net_index), -1) + 1 AS n FROM pons')).rows[0].n;
    const newPons = [];
    for (const s of planned) {
      const key = `${s.olt}|${s.pon}`;
      if (pons.has(key)) continue;
      const net = networkFor(nextIndex);
      const pon = { olt: s.olt, port: s.pon, cvlan: cvlanFor(s.pon), ...net, net_index: nextIndex++, pool_size: PON_POOL };
      pons.set(key, pon);
      newPons.push(pon);
    }
    await store.bulkInsert(c, 'pons', ['olt', 'port', 'cvlan', 'network', 'gateway', 'net_index', 'pool_size'], newPons);
    for (const plan of new Map(planned.map((s) => [s.plan.name, s.plan])).values()) {
      await store.ensurePlan(c, { name: plan.name, down: plan.down, up: plan.up, comment: 'Derivado del plan de ISP-365' });
    }
    const oltRows = new Map((await c.query('SELECT name, svlan FROM olts')).rows.map((o) => [o.name, o]));

    const rows = planned.map((s) => {
      const pon = pons.get(`${s.olt}|${s.pon}`);
      const id = serviceId(s.sn, s.salt);
      const row = {
        id, ref: null, sn: s.sn, name: `Cliente Sim ${s.contract}`, contract: s.contract, comment: 'Sembrado por el simulador',
        olt: s.olt, pon: s.pon, ont_id: s.ontId, svlan: oltRows.get(s.olt)?.svlan ?? null, cvlan: pon.cvlan, user_vlan: pon.cvlan,
        iface: `vlan${pon.cvlan}`, ipv4_network: pon.network, ipv4_gateway: pon.gateway, ipv4_address: store.ipFor(pon, s.ontId),
        ipv6: null, plan: s.plan.name, iptv: false, expires: null, expires_at: null, state: 'active', auto_suspended: false,
        online: true, olt_service_ports: portsFor(id, false), ont: { vendor: 'HWTC', model: 'HG8145V5' },
        caso: s.caso, created, updated: created,
      };
      if (s.salt === '') {
        if (s.caso === 'OK_SUSPENDIDO') row.state = 'suspended';
        if (s.caso === 'ESTADO_ERROR') row.state = 'error';
        if (s.caso === 'ESTADO_ADOPTED') row.state = 'adopted';
        if (s.caso === 'OFFLINE') row.online = false;
        if (s.caso === 'ETIQUETA_DISTINTA') row.contract = `X-${s.contract}`;
        if (s.caso === 'CON_VENCIMIENTO') {
          const at = new Date(created.getTime() + 30 * 86400000);
          row.expires = clock.stamp(at).slice(0, 10);
          row.expires_at = new Date(`${row.expires}T00:00:00-05:00`);
        }
      }
      return row;
    });
    await store.bulkInsert(c, 'services', store.SERVICE_INSERT_COLUMNS, rows, store.SERVICE_JSON_COLUMNS);
    await store.bulkInsert(c, 'seed_cases', ['contrato_numero', 'contrato_id', 'sn', 'caso', 'esperado_status', 'esperado_code', 'esperado_note', 'service_id'], cases);

    const resumen = { contratos: contracts.length, sin_sn_valido: sinSn, servicios: rows.length, casos: conteos, pons: newPons.length };
    await c.query('INSERT INTO seed_runs (origen, perfil, semilla, huella, conteos) VALUES ($1,$2,$3,$4,$5)', [origen, perfil.nombre ?? null, semilla, huella, JSON.stringify(resumen)]);
    return resumen;
  });
}

export const countSeedCases = () =>
  pool.query('SELECT caso, count(*)::int AS n FROM seed_cases GROUP BY caso ORDER BY caso').then((r) => r.rows);
