import express, { Router } from 'express';
import { pool, tx } from './db.js';
import * as store from './store.js';
import * as clock from './clock.js';
import { BngError } from './errors.js';
import { canonicalGponSn, normalizeGponSn } from './sn.js';
import { formatService, parseExpires } from './rules.js';
import { loadFile, loadProfile, sembrar, syntheticRows, mulberry32 } from './seed.js';
import { crearServicioManual, eliminarServicioManual } from './manual.js';

/** API de control del simulador (no existe en el BNG real). Todo cambio queda en service_events con origen `control`. */
export const control = Router();
control.use(express.json());

const flag = (v) => v === true || ['1', 'true', 'yes'].includes(String(v ?? '').toLowerCase());
const limitOf = (v, def = 100) => Math.min(Math.max(Number.parseInt(v ?? '', 10) || def, 1), 1000);
const view = (row) => formatService(row, { live: true, at: clock.now(), stamp: clock.stamp });

control.post('/reset', async (req, res) => {
  const opts = { ...req.query, ...req.body };
  await tx(async (c) => {
    await store.resetScenario(c, { todo: flag(opts.todo), bitacora: flag(opts.bitacora) });
    if (flag(opts.todo)) await store.ensureDefaults(c);
  });
  res.json({ ok: true });
});

control.post('/sembrar', async (req, res) => {
  const { origen = 'export', archivo, perfil = 'migracion-mixta', semilla = 1, servicios = 1000 } = req.body ?? {};
  const profile = await loadProfile(perfil);
  let filas;
  let huella = null;
  if (origen === 'sintetico') {
    filas = syntheticRows(Math.min(Number(servicios) || 0, 50000), mulberry32(Number(semilla) || 1));
  } else if (origen === 'export') {
    if (!archivo) throw new BngError(400, "Falta 'archivo' (ruta del export de ISP-365)");
    ({ rows: filas, huella } = await loadFile(archivo));
  } else {
    throw new BngError(400, "'origen' debe ser 'export' o 'sintetico'");
  }
  const resumen = await sembrar({ filas, perfil: profile, semilla: Number(semilla) || 1, origen, huella });
  res.json({ ok: true, perfil: profile.nombre ?? perfil, ...resumen });
});

control.get('/estado', async (_req, res) => {
  const [services, olts, pons, run, log] = await Promise.all([
    pool.query('SELECT olt, state, count(*)::int AS n FROM services GROUP BY olt, state ORDER BY olt, state'),
    store.listOlts(),
    pool.query('SELECT count(*)::int AS n FROM pons'),
    pool.query('SELECT * FROM seed_runs ORDER BY id DESC LIMIT 1'),
    pool.query('SELECT count(*)::int AS n FROM request_log'),
  ]);
  res.json({
    ok: true,
    reloj: { ...clock.getState(), ahora: clock.stamp() },
    config: store.getFlags(),
    escenario: run.rows[0] ?? null,
    olts: olts.map((o) => ({ name: o.name, up: o.up, readonly: o.readonly, operator: o.operator })),
    pons: pons.rows[0].n,
    servicios: services.rows,
    peticiones_registradas: log.rows[0].n,
  });
});

control.get('/servicios', async (req, res) => {
  const filter = {
    olt: req.query.olt || undefined, state: req.query.estado || undefined, contract: req.query.contrato || undefined,
    q: req.query.q || undefined, sn: req.query.sn ? canonicalGponSn(req.query.sn) : undefined,
  };
  const limit = limitOf(req.query.limit);
  const offset = Math.max(Number.parseInt(req.query.offset ?? '', 10) || 0, 0);
  const [rows, total] = await Promise.all([store.listServices({ ...filter, limit, offset }), store.countServices(filter)]);
  res.json({ ok: true, total, count: rows.length, offset, services: rows.map(view) });
});

control.post('/servicios', async (req, res) => {
  res.status(201).json({ ok: true, service: await crearServicioManual(req.body ?? {}) });
});

control.delete('/servicios/:id', async (req, res) => {
  res.json({ ok: true, deleted: await eliminarServicioManual(req.params.id) });
});

// ── OLT ───────────────────────────────────────────────────────────────────

control.get('/olts', async (_req, res) => {
  const [olts, usage] = await Promise.all([store.listOlts(), store.oltUsage()]);
  res.json({ ok: true, olts: olts.map((o) => ({ ...o, ...usage.get(o.name) })) });
});

const oltFields = (b) => {
  const out = {};
  for (const k of ['vendor', 'product', 'protocol', 'host', 'comment']) if (b[k] !== undefined) out[k] = String(b[k]).trim() || null;
  for (const k of ['svlan', 'iptv_vlan']) {
    if (b[k] === undefined || b[k] === '' || b[k] === null) continue;
    const n = Number(b[k]);
    if (!Number.isInteger(n) || n < 1 || n > 4094) throw new BngError(400, `'${k}' debe estar entre 1 y 4094`);
    out[k] = n;
  }
  for (const k of ['readonly', 'operator', 'up']) if (b[k] !== undefined) out[k] = flag(b[k]);
  return out;
};

control.post('/olts', async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  if (!/^[\w.-]{2,60}$/.test(name)) throw new BngError(400, "El nombre debe tener 2 a 60 caracteres (letras, numeros, . _ -)");
  if (await store.getOlt(name)) throw new BngError(409, `La OLT '${name}' ya existe`);
  const f = oltFields(req.body);
  await store.ensureOlt(pool, {
    name, vendor: f.vendor ?? 'huawei', product: f.product ?? 'MA5800', protocol: f.protocol ?? 'ssh',
    host: f.host ?? null, svlan: f.svlan ?? null, iptv_vlan: f.iptv_vlan ?? null, comment: f.comment ?? 'Creada a mano', readonly: f.readonly ?? false,
  });
  const patch = { ...f };
  delete patch.readonly;
  res.status(201).json({ ok: true, olt: await store.updateOlt(name, patch) });
});

control.patch('/olts/:name', async (req, res) => {
  if (!(await store.getOlt(req.params.name))) throw new BngError(404, `No OLT '${req.params.name}'`);
  res.json({ ok: true, olt: await store.updateOlt(req.params.name, oltFields(req.body ?? {})) });
});

control.delete('/olts/:name', async (req, res) => {
  const usage = (await store.oltUsage()).get(req.params.name);
  if (!usage) throw new BngError(404, `No OLT '${req.params.name}'`);
  if (usage.servicios > 0) throw new BngError(409, `La OLT tiene ${usage.servicios} servicio(s); eliminelos primero`);
  await store.deleteOlt(req.params.name);
  res.json({ ok: true });
});

// ── Planes ────────────────────────────────────────────────────────────────

control.get('/planes', async (_req, res) => res.json({ ok: true, planes: await store.plansWithUsage() }));

control.post('/planes', async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const down = Number(req.body?.down_mbps);
  const up = Number(req.body?.up_mbps);
  if (!/^[\w.-]{2,60}$/.test(name)) throw new BngError(400, 'El nombre debe tener 2 a 60 caracteres (letras, numeros, . _ -)');
  if (![down, up].every((n) => Number.isInteger(n) && n > 0)) throw new BngError(400, "'down_mbps' y 'up_mbps' deben ser enteros positivos");
  if (await store.getPlan(pool, name)) throw new BngError(409, `El plan '${name}' ya existe`);
  res.status(201).json({ ok: true, plan: await store.ensurePlan(pool, { name, down, up, comment: req.body?.comment ? String(req.body.comment) : null }) });
});

control.delete('/planes/:name', async (req, res) => {
  if (!(await store.getPlan(pool, req.params.name))) throw new BngError(404, `No plan '${req.params.name}'`);
  const used = await store.countServicesOfPlan(req.params.name);
  if (used > 0) throw new BngError(409, `El plan lo usan ${used} servicio(s)`);
  await pool.query('DELETE FROM plans WHERE name = $1', [req.params.name]);
  res.json({ ok: true });
});

// ── ONT sin registrar ─────────────────────────────────────────────────────

control.get('/ont', async (req, res) => {
  const rows = await store.listAutofind(req.query.olt || undefined);
  res.json({ ok: true, count: rows.length, onts: rows.map((r) => ({ ...r, seen_at: clock.stamp(r.seen_at) })) });
});

control.delete('/ont/:olt/:sn', async (req, res) => {
  await store.delAutofind(pool, req.params.olt, canonicalGponSn(req.params.sn));
  res.json({ ok: true });
});

/** Cambia un servicio por fuera del ERP (para provocar deriva): state, online, plan, name, contract, expires. */
control.post('/servicio/:id', async (req, res) => {
  const body = req.body ?? {};
  const row = await tx(async (c) => {
    const found = await store.findService(c, req.params.id, { forUpdate: true });
    if (!found) throw new BngError(404, `No service '${req.params.id}'`);
    const patch = {};
    for (const key of ['state', 'plan', 'name', 'contract', 'comment']) if (body[key] !== undefined) patch[key] = body[key];
    if (body.online !== undefined) patch.online = flag(body.online);
    if (body.expires !== undefined) {
      const parsed = parseExpires(body.expires);
      if (!parsed) throw new BngError(400, "'expires' invalido");
      patch.expires = parsed.text;
      patch.expires_at = parsed.at;
    }
    if (patch.state !== undefined) patch.auto_suspended = false;
    const next = await store.patchService(c, found.id, patch);
    await store.addEvent(c, found.id, 'control-patch', 'control', Object.fromEntries(Object.keys(patch).map((k) => [k, found[k]])), patch);
    return next;
  });
  res.json({ ok: true, service: view(row) });
});

/** Agrega una ONT a la lista de ONT sin servicio de una OLT. */
control.post('/ont', async (req, res) => {
  const { olt, sn, pon, vendor, model } = req.body ?? {};
  const canonical = normalizeGponSn(sn);
  if (!olt || !canonical || !pon) throw new BngError(400, "Se requieren 'olt', 'sn' valido y 'pon'");
  if (!(await store.getOlt(olt))) throw new BngError(404, `No OLT '${olt}'`);
  await store.putAutofind(pool, { olt, sn: canonical, pon, vendor, model });
  res.json({ ok: true, sn: canonical });
});

const UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };

control.post('/reloj', async (req, res) => {
  const { accion, duracion } = req.body ?? {};
  if (accion === 'congelar') clock.freeze();
  else if (accion === 'reanudar') clock.resume();
  else if (accion === 'avanzar') {
    const m = /^(\d+)\s*(ms|s|m|h|d)$/.exec(String(duracion ?? '').trim());
    if (!m) throw new BngError(400, "'duracion' invalida (ej. 30m, 2h, 3d)");
    clock.advance(Number(m[1]) * UNITS[m[2]]);
  } else throw new BngError(400, "'accion' debe ser congelar, reanudar o avanzar");
  await store.saveClock();
  const suspendidos = await store.sweepExpired();
  res.json({ ok: true, reloj: { ...clock.getState(), ahora: clock.stamp() }, suspendidos_por_vencimiento: suspendidos });
});

control.post('/config', async (req, res) => {
  const patch = {};
  if (req.body?.estricto_autofind !== undefined) patch.estricto_autofind = flag(req.body.estricto_autofind);
  if (req.body?.latencia_olt_ms !== undefined) {
    const n = Number(req.body.latencia_olt_ms);
    if (!Number.isFinite(n) || n < 0 || n > 180000) throw new BngError(400, "'latencia_olt_ms' debe estar entre 0 y 180000");
    patch.latencia_olt_ms = n;
  }
  res.json({ ok: true, config: await store.setFlags(patch) });
});

control.get('/bitacora', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, at, method, path, action, params, status, ms FROM request_log
      ${req.query.accion ? 'WHERE action = $2' : ''} ORDER BY id DESC LIMIT $1`,
    req.query.accion ? [limitOf(req.query.limit), req.query.accion] : [limitOf(req.query.limit)],
  );
  res.json({ ok: true, count: rows.length, peticiones: rows });
});

control.get('/esperado', async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.contrato) { params.push(req.query.contrato); where.push(`contrato_numero = $${params.length}`); }
  if (req.query.caso) { params.push(req.query.caso); where.push(`caso = $${params.length}`); }
  params.push(limitOf(req.query.limit));
  const { rows } = await pool.query(
    `SELECT * FROM seed_cases ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY contrato_numero LIMIT $${params.length}`,
    params,
  );
  res.json({ ok: true, count: rows.length, esperado: rows });
});

control.get('/eventos', async (req, res) => {
  const params = [];
  const where = [];
  if (req.query.servicio) {
    const s = await store.findService(pool, String(req.query.servicio));
    params.push(s?.id ?? String(req.query.servicio));
    where.push(`service_id = $${params.length}`);
  }
  if (req.query.desde) { params.push(req.query.desde); where.push(`at >= $${params.length}`); }
  params.push(limitOf(req.query.limit));
  const { rows } = await pool.query(
    `SELECT * FROM service_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT $${params.length}`,
    params,
  );
  res.json({ ok: true, count: rows.length, eventos: rows });
});

control.post('/pausa', async (_req, res) => res.json({ ok: true, config: await store.setFlags({ pausado: true }) }));
control.post('/reanudar', async (_req, res) => res.json({ ok: true, config: await store.setFlags({ pausado: false }) }));
