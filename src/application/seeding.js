import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { tx, bulkInsert } from '../infrastructure/db.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import * as plans from '../infrastructure/repositories/plans.js';
import * as ponRepo from '../infrastructure/repositories/pons.js';
import * as history from '../infrastructure/repositories/history.js';
import * as clock from '../domain/clock.js';
import { BngError } from '../domain/errors.js';
import { normalizeGponSn } from '../domain/sn.js';
import { PON_POOL, cvlanFor, networkFor, parsePon, portsFor, serviceId } from '../domain/rules.js';
import { CASOS, mulberry32, parseRows, pickCaso, planFromName, syntheticRows } from '../domain/seedData.js';
import { ensureDefaults } from './catalog.js';
import { saveAuto } from './snapshots.js';

// ── Carga de insumos ──────────────────────────────────────────────────────

export async function loadProfile(name) {
  if (!/^[\w-]+$/.test(name)) throw new BngError(400, 'Nombre de perfil invalido');
  try {
    return JSON.parse(await readFile(new URL(`../../perfiles/${name}.json`, import.meta.url), 'utf8'));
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
    await services.resetScenario(c);

    // OLT: las que ISP-365 menciona (op_olt_id) mas las por defecto.
    for (const id of new Set(contracts.map((x) => x.op_olt_id).filter(Boolean))) {
      await olts.ensureOlt(c, olts.oltDefaults(Number(id)));
    }
    await ensureDefaults(c);
    const writable = (await olts.listOlts(c)).filter((o) => !o.readonly && !o.operator && o.up).map((o) => o.name);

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
    const pons = new Map((await ponRepo.listPons(c)).map((p) => [`${p.olt}|${p.port}`, p]));
    let nextIndex = await ponRepo.nextNetIndex(c);
    const newPons = [];
    for (const s of planned) {
      const key = `${s.olt}|${s.pon}`;
      if (pons.has(key)) continue;
      const net = networkFor(nextIndex);
      const pon = { olt: s.olt, port: s.pon, cvlan: cvlanFor(s.pon), ...net, net_index: nextIndex++, pool_size: PON_POOL };
      pons.set(key, pon);
      newPons.push(pon);
    }
    await bulkInsert(c, 'pons', ['olt', 'port', 'cvlan', 'network', 'gateway', 'net_index', 'pool_size'], newPons);
    for (const plan of new Map(planned.map((s) => [s.plan.name, s.plan])).values()) {
      await plans.ensurePlan(c, { name: plan.name, down: plan.down, up: plan.up, comment: 'Derivado del plan de ISP-365' });
    }
    const oltRows = new Map((await olts.listOlts(c)).map((o) => [o.name, o]));

    const rows = planned.map((s) => {
      const pon = pons.get(`${s.olt}|${s.pon}`);
      const id = serviceId(s.sn, s.salt);
      const row = {
        id, ref: null, sn: s.sn, name: `Cliente Sim ${s.contract}`, contract: s.contract, comment: 'Sembrado por el simulador',
        olt: s.olt, pon: s.pon, ont_id: s.ontId, svlan: oltRows.get(s.olt)?.svlan ?? null, cvlan: pon.cvlan, user_vlan: pon.cvlan,
        iface: `vlan${pon.cvlan}`, ipv4_network: pon.network, ipv4_gateway: pon.gateway, ipv4_address: ponRepo.ipFor(pon, s.ontId),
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
    await bulkInsert(c, 'services', services.SERVICE_INSERT_COLUMNS, rows, services.SERVICE_JSON_COLUMNS);
    await bulkInsert(c, 'seed_cases', ['contrato_numero', 'contrato_id', 'sn', 'caso', 'esperado_status', 'esperado_code', 'esperado_note', 'service_id'], cases);

    const resumen = { contratos: contracts.length, sin_sn_valido: sinSn, servicios: rows.length, casos: conteos, pons: newPons.length };
    await history.insertSeedRun(c, { origen, perfil: perfil.nombre ?? null, semilla, huella, resumen });
    return resumen;
  });
}

/** Siembra desde un export de ISP-365 (`origen: export`) o sintetica por volumen (`origen: sintetico`). */
export async function runSeed({ origen = 'export', archivo, perfil = 'migracion-mixta', semilla = 1, servicios = 1000 } = {}) {
  const profile = await loadProfile(perfil);
  const seed = Number(semilla) || 1;
  let filas;
  let huella = null;
  if (origen === 'sintetico') {
    filas = syntheticRows(Math.min(Number(servicios) || 0, 50000), mulberry32(seed));
  } else if (origen === 'export') {
    if (!archivo) throw new BngError(400, "Falta 'archivo' (ruta del export de ISP-365)");
    ({ rows: filas, huella } = await loadFile(archivo));
  } else {
    throw new BngError(400, "'origen' debe ser 'export' o 'sintetico'");
  }
  await saveAuto();
  const resumen = await sembrar({ filas, perfil: profile, semilla: seed, origen, huella });
  return { perfil: profile.nombre ?? perfil, ...resumen };
}
