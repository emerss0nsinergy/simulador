// M0. Genera el lote de contratos de prueba masiva de corte y reconexion.
//
// Produce, con los mismos datos de partida:
//   M1-crear-lote.sql           ERP: clientes, contratos, servicios tecnicos, ciclos, facturas, suscripciones del motor...
//   M2-servicios-simulador.json Simulador BNG: un servicio por contrato (mismo SN, OLT, PON, IP e id svc_...)
//
// Es determinista: la misma cantidad y semilla producen siempre los mismos archivos. Solo usa funciones del
// simulador (../../simulador-bng/src/domain) para que el id svc_..., la IP y la C-VLAN coincidan con las del BNG simulado.
//
// Uso (Git Bash, en esta carpeta):
//   node M0-generar-lote.mjs                      150 contratos, semilla 1
//   node M0-generar-lote.mjs --cantidad 300       otra cantidad (se reparte en las mismas proporciones)
//   node M0-generar-lote.mjs --semilla 7          otro reparto de nombres y fechas

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addressFor, cvlanFor, macFor, serviceId } from '../../simulador-bng/src/domain/rules.js';
import { normalizeGponSn } from '../../simulador-bng/src/domain/sn.js';
import { PERSONAS } from './M0-nombres.mjs';

const aqui = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opcion = (nombre, def) => {
  const i = args.indexOf(`--${nombre}`);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : def;
};
const CANTIDAD = opcion('cantidad', 150);
const SEMILLA = opcion('semilla', 1);
if (!Number.isInteger(CANTIDAD) || CANTIDAD < 11 || CANTIDAD > 2000) throw new Error('--cantidad debe estar entre 11 y 2000');

// ── Categorias: proporcion en 150 contratos, rango de vencimiento (dias respecto de hoy) y que se espera ─────
// `due`: vence la factura vigente en [min, max] dias desde hoy (negativo = ya vencida).
// Las vencidas llegan a 13 dias como maximo para que el ciclo no emita la factura siguiente durante la prueba.
export const CATEGORIAS = [
  { cat: 'AL_DIA_PAGADA', peso: 30, due: [1, 21], sim: 'active', espera: 'Sin cambios. Factura pagada.' },
  { cat: 'AL_DIA_VIGENTE', peso: 20, due: [8, 20], sim: 'active', espera: 'Sin cambios. Factura vigente sin vencer (fuera de la ventana de preaviso).' },
  { cat: 'POR_CORTAR', peso: 30, due: [-12, -5], sim: 'active', espera: 'El tick la corta: SUSPENDED/CUT en el motor y suspended en el BNG.' },
  { cat: 'EN_GRACIA', peso: 10, due: [-3, -1], sim: 'active', espera: 'No se corta hoy; se corta a la medianoche de su fecha de corte o al adelantar el tiempo (M5).' },
  { cat: 'SIN_PREAVISO', peso: 8, due: [-10, -5], sim: 'active', espera: 'No se corta: falta el preaviso. Con notificaciones encendidas el tick lo envia y el corte llega 5 dias despues.' },
  { cat: 'PROMESA_VIGENTE', peso: 12, due: [-9, -2], sim: 'active', espera: 'No se corta mientras la promesa este vigente; el corte queda a la medianoche del dia siguiente a la promesa.' },
  { cat: 'PROMESA_INCUMPLIDA', peso: 5, due: [-13, -8], sim: 'active', espera: 'El tick la corta: la promesa ya esta incumplida (BROKEN).' },
  { cat: 'SUSPENDIDO_MORA', peso: 20, due: [-13, -9], sim: 'suspended', espera: 'Ya cortada. Pagar la factura (M6) y el tick la reconecta.' },
  { cat: 'SUSPENDIDO_PARCIAL', peso: 5, due: [-13, -9], sim: 'suspended', espera: 'Ya cortada con un pago parcial. Pagar el resto (M6) y el tick la reconecta.' },
  { cat: 'CONGELADO', peso: 7, due: [1, 21], sim: 'suspended', espera: 'Congelada sin deuda (SAC). El motor de mora no la toca; el BNG la tiene suspendida.' },
  { cat: 'CONGELADO_CON_DEUDA', peso: 3, due: [-9, -6], sim: 'suspended', espera: 'Congelada y con factura vencida: el motor no pisa la suspension del congelamiento; queda con network_error_code = HELD_BY_OTHER (Caso 9 de la guia de mora).' },
];

// ── Semilla y utilidades ────────────────────────────────────────────────────────────────────────────────────
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const azar = mulberry32(SEMILLA);
const entre = ([lo, hi], n) => lo + ((n * 7 + Math.floor(azar() * 1000)) % (hi - lo + 1));
const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const pad = (n, w = 4) => String(n).padStart(w, '0');

// Clientes con nombres de personajes y celebridades (M0-nombres.mjs). PMORA-0001 es siempre "Messi Ronaldo"; el resto se mezcla
// con una semilla propia (no consume `azar`, asi las fechas del lote no cambian) y no se repite mientras haya nombres de sobra.
const azarNombres = mulberry32(SEMILLA * 7919 + 13);
const mezclados = PERSONAS.slice(1);
for (let i = mezclados.length - 1; i > 0; i--) {
  const j = Math.floor(azarNombres() * (i + 1));
  [mezclados[i], mezclados[j]] = [mezclados[j], mezclados[i]];
}
const ORDEN_NOMBRES = [PERSONAS[0], ...mezclados];

const PLANES = [
  { nombre: 'PM Internet 100M', bng: 'plan_100_50', bajada: 100, subida: 50, precio: 60000 },
  { nombre: 'PM Internet 200M', bng: 'plan_200_100', bajada: 200, subida: 100, precio: 80000 },
  { nombre: 'PM Internet 300M', bng: 'plan_300_150', bajada: 300, subida: 150, precio: 100000 },
];
// Tres OLT y cuatro PON por OLT. Se evita la tarjeta 0 para no chocar con servicios que ya haya en el simulador.
const OLTS = [
  { nombre: 'SIM-OLT-01', svlan: 1001, host: '10.255.0.1' },
  { nombre: 'SIM-OLT-02', svlan: 1002, host: '10.255.0.2' },
  { nombre: 'SIM-OLT-03', svlan: 1003, host: '10.255.0.3' },
];
const PONES = ['0/1/0', '0/1/1', '0/2/0', '0/2/1'];
const BASE_RED = 200; // indice de la primera red /24 de PON: 100.64.200.0/24

// ── Reparto por categoria (en bloques contiguos: PMORA-0001.. son AL_DIA_PAGADA, etc.) ──────────────────────
const pesoTotal = CATEGORIAS.reduce((s, c) => s + c.peso, 0);
const cuentas = CATEGORIAS.map((c) => Math.max(1, Math.floor((c.peso * CANTIDAD) / pesoTotal)));
for (let i = 0; cuentas.reduce((s, c) => s + c, 0) < CANTIDAD; i = (i + 1) % cuentas.length) cuentas[i]++;
for (let i = 0; cuentas.reduce((s, c) => s + c, 0) > CANTIDAD; i = (i + 1) % cuentas.length) if (cuentas[i] > 1) cuentas[i]--;

const contratos = [];
CATEGORIAS.forEach((c, ci) => {
  for (let j = 0; j < cuentas[ci]; j++) {
    const n = contratos.length + 1;
    const o = (n - 1) % OLTS.length;
    const k = Math.floor((n - 1) / OLTS.length);
    const pon = PONES[k % PONES.length];
    const ontId = Math.floor(k / PONES.length);
    const red = BASE_RED + o * PONES.length + (k % PONES.length);
    const ip = addressFor(red, ontId);
    const snTexto = `HWTC${(0xa0000000 + n).toString(16).toUpperCase()}`;
    const sn = normalizeGponSn(snTexto);
    const [, slot, puerto] = pon.split('/').map(Number);
    const { nombre, apellido } = ORDEN_NOMBRES[(n - 1) % ORDEN_NOMBRES.length];
    contratos.push({
      n, num: `PMORA-${pad(n)}`, cat: c.cat, simEstado: c.sim,
      nombre, apellido, cedula: `99${pad(n, 8)}`, email: `pmora${pad(n)}@example.invalid`, tel: `30090${pad(n, 5)}`,
      direccion: `Calle ${10 + (n % 80)} # ${5 + (n % 40)}-${10 + (n % 60)} (prueba mora)`,
      olt: OLTS[o].nombre, svlan: OLTS[o].svlan, pon, ontId, ip, sn, snTexto, bng: serviceId(sn), vlan: cvlanFor(pon), slot, puerto,
      planIdx: n % PLANES.length, hist: 1 + (n % 2), dueOff: entre(c.due, n),
      promOff: c.cat === 'PROMESA_VIGENTE' ? 2 + ((n * 5) % 9) : c.cat === 'PROMESA_INCUMPLIDA' ? -(1 + (n % 3)) : 0,
      frzIni: -(3 + (n % 6)), frzFin: 20 + (n % 10), rx: -(19 + (n % 7) * 0.5),
    });
  }
});

// ── M2: servicios del simulador ─────────────────────────────────────────────────────────────────────────────
const simulador = {
  generado: 'M0-generar-lote.mjs',
  cantidad: contratos.length,
  planes: PLANES.map((p) => ({ name: p.bng, down_mbps: p.bajada, up_mbps: p.subida })),
  servicios: contratos.map((c) => ({
    contrato: c.num, categoria: c.cat, svc: c.bng,
    sn: c.sn, olt: c.olt, pon: c.pon, ont_id: c.ontId, ip: c.ip, plan: PLANES[c.planIdx].bng,
    state: c.simEstado, online: true, ref: c.num, name: `${c.nombre} ${c.apellido}`, contract: c.num,
  })),
};
writeFileSync(join(aqui, 'M2-servicios-simulador.json'), `${JSON.stringify(simulador, null, 2)}\n`);

// ── M1: SQL del ERP ─────────────────────────────────────────────────────────────────────────────────────────
const filas = contratos.map((c) => `  (${[
  c.n, q(c.num), q(c.cat), q(c.nombre), q(c.apellido), q(c.cedula), q(c.email), q(c.tel), q(c.direccion),
  q(c.olt), c.svlan, q(c.pon), c.ontId, q(c.ip), q(c.sn), q(c.bng), c.planIdx, c.hist, c.dueOff, c.promOff, c.frzIni, c.frzFin, c.rx,
].join(', ')})`).join(',\n');

const planesValores = PLANES.map((p, i) => `    (${i}, ${q(p.nombre)}, ${q(p.bng)}, ${p.bajada}, ${p.subida}, ${p.precio})`).join(',\n');
const oltsValores = OLTS.map((o) => `    (${q(o.nombre)}, ${q(o.host)})`).join(',\n');

const sql = `-- M1. Lote de ${contratos.length} contratos nativos GPON para pruebas masivas de corte y reconexion por mora.
-- GENERADO por M0-generar-lote.mjs (semilla ${SEMILLA}); no se edita a mano: se vuelve a generar.
--
-- Crea, todo con identificadores deterministas (md5 del numero de contrato) y en una sola transaccion:
--   - 3 planes de velocidad (PM Internet 100M/200M/300M) ligados a los planes del simulador, y las OLT SIM-OLT-02/03 si faltan;
--   - por contrato: cliente, contrato INSTALLED, item del plan, instalacion, servicio tecnico GPON (con el svc_... del
--     simulador), acta inicial, ubicacion SERVICIO del almacen, OT de instalacion COMPLETADO y puerto NAP asignado
--     (queda OCCUPIED), ciclo de facturacion ACTIVE, facturas (1 o 2 pagadas de historial + la vigente), items, impuestos,
--     entregas, recibos y pagos, suscripcion del motor de mora (control_plane SINERGY) y la bitacora del corte;
--   - segun la categoria: preaviso enviado, promesa de pago, ventana sin servicio, congelamiento con su ticket.
-- Las fechas son relativas a hoy (current_date): se puede ejecutar cualquier dia.
-- Cada contrato queda marcado en contracts.observations como 'PMORA|<CATEGORIA>'.
--
-- Uso (Git Bash, en esta carpeta). Primero en simulacion (hace todo y deshace):
--   docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v simular=1 < M1-crear-lote.sql
-- Real:
--   docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy < M1-crear-lote.sql
-- Otro tenant (por defecto 'sinergy'):  -v tenant=otro-slug
--
-- Requiere: plantilla de facturacion por defecto, al menos una OLT y un contrato con barrio en el tenant, el area
-- "Atencion al Cliente" (para el ticket de los congelamientos), el tipo de ubicacion SERVICIO y tantos puertos NAP libres
-- como contratos. Aborta con un mensaje claro si algo falta o si el lote ya existe.
-- Normalmente no se ejecuta a mano: "node M3-cargar-simulador.mjs" aplica este archivo y carga el simulador.
-- Para borrarlo: M7-borrar-lote.sh.

\\set ON_ERROR_STOP on
\\if :{?tenant}
\\else
  \\set tenant sinergy
\\endif

BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

-- UUID determinista con version 4 y variante RFC 4122 (md5(...)::uuid a secas lo rechaza @IsUUID() de class-validator).
CREATE FUNCTION pg_temp.uid(seed text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (substr(h, 1, 12) || '4' || substr(h, 14, 3)
          || substr('89ab', 1 + (get_byte(decode('0' || substr(h, 17, 1), 'hex'), 0) % 4), 1) || substr(h, 18, 15))::uuid
    FROM (SELECT md5(seed) AS h) x
$$;

-- ── 0. Parametros tomados de la base ────────────────────────────────────────────────────────────────────────
CREATE TEMP TABLE _p ON COMMIT DROP AS
SELECT t.id AS tenant_id,
       bt.id AS template_id,
       COALESCE(bt.grace_days, gs.grace_days, 0)::int AS grace,
       COALESCE(bt.min_notice_days, 5)::int AS min_notice,
       COALESCE(gs.cut_time, time '00:00') AS cut_time,
       (SELECT o."projectId" FROM olts o WHERE o."tenantId" = t.id ORDER BY (o.name = 'SIM-OLT-01') DESC, o."createdAt" LIMIT 1) AS project_id,
       geo.muni, geo.barrio,
       (SELECT a.id FROM ticket_areas a WHERE a.tenant_id = t.id AND a.nombre = 'Atención al Cliente' LIMIT 1) AS area_id
  FROM tenants t
  LEFT JOIN billing_templates bt ON bt.tenant_id = t.id AND bt.is_default AND bt.active
  LEFT JOIN global_settings gs ON gs."tenantId" = t.id
  LEFT JOIN LATERAL (SELECT c."municipalityId" AS muni, c."neighborhoodId" AS barrio FROM contracts c
                      WHERE c.tenant_id = t.id AND c."neighborhoodId" IS NOT NULL ORDER BY c."createdAt" LIMIT 1) geo ON true
 WHERE t.slug = :'tenant';

DO $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM _p;
  IF NOT FOUND THEN RAISE EXCEPTION 'No existe el tenant indicado (-v tenant=...)'; END IF;
  IF p.template_id IS NULL THEN RAISE EXCEPTION 'El tenant no tiene plantilla de facturacion por defecto activa'; END IF;
  IF p.project_id IS NULL THEN RAISE EXCEPTION 'El tenant no tiene ninguna OLT de la cual tomar el proyecto'; END IF;
  IF p.barrio IS NULL THEN RAISE EXCEPTION 'No hay un contrato con barrio de donde copiar municipio y barrio'; END IF;
  IF p.area_id IS NULL THEN RAISE EXCEPTION 'Falta el area "Atencion al Cliente" (ticket de los congelamientos)'; END IF;
  IF EXISTS (SELECT 1 FROM contracts WHERE tenant_id = p.tenant_id AND "contractNumber" LIKE 'PMORA-%') THEN
    RAISE EXCEPTION 'El lote PMORA ya existe: borrelo con M7-borrar-lote.sh antes de volver a crearlo';
  END IF;
  RAISE NOTICE 'Tenant % | gracia % dias | preaviso minimo % dias | hora de corte %', p.tenant_id, p.grace, p.min_notice, p.cut_time;
END $$;

-- ── 1. OLT y planes de velocidad ────────────────────────────────────────────────────────────────────────────
INSERT INTO olts ("tenantId", "projectId", name, "managementIp", "bngName", metadata)
SELECT p.tenant_id, p.project_id, v.nombre, v.ip::inet, v.nombre,
       jsonb_build_object('model', 'MA5800', 'active', true, 'vendor', 'huawei', 'description', 'Simulada')
  FROM _p p
 CROSS JOIN (VALUES
${oltsValores}
 ) v(nombre, ip)
 WHERE NOT EXISTS (SELECT 1 FROM olts o WHERE o."tenantId" = p.tenant_id AND o.name = v.nombre);

CREATE TEMP TABLE _plan ON COMMIT DROP AS
SELECT v.idx, pg_temp.uid('pmora:plan:' || v.idx) AS id, v.nombre, v.bng, v.bajada, v.subida, v.precio
  FROM (VALUES
${planesValores}
 ) v(idx, nombre, bng, bajada, subida, precio);

INSERT INTO service_plans (id, type, name, description, price, "uploadSpeed", "downloadSpeed", "isActive", "tenantId", tenant_id, service_category, bng_plan_name)
SELECT pl.id, 'plan', pl.nombre, 'Plan de prueba masiva de mora (' || pl.bajada || '/' || pl.subida || ' Mbps)', pl.precio,
       pl.subida, pl.bajada, true, p.tenant_id, p.tenant_id, 'internet', pl.bng
  FROM _plan pl CROSS JOIN _p p
 WHERE NOT EXISTS (SELECT 1 FROM service_plans s WHERE s.id = pl.id);

-- ── 2. Lote: una fila por contrato (numero, categoria, cliente, red, y desplazamientos de fechas) ────────────
CREATE TEMP TABLE _lote (
  n int, num text, cat text, nombre text, apellido text, cedula text, email text, tel text, direccion text,
  olt text, svlan int, pon text, ont_id int, ip text, sn text, bng text,
  plan_idx int, hist int, due_off int, prom_off int, frz_ini int, frz_fin int, rx numeric
) ON COMMIT DROP;
INSERT INTO _lote VALUES
${filas};

-- Derivados: identificadores, fechas y banderas por categoria.
CREATE TEMP TABLE _c ON COMMIT DROP AS
SELECT l.*, p.tenant_id, p.template_id, p.grace, p.min_notice, p.cut_time, p.muni, p.barrio, p.area_id,
       pl.id AS plan_id, pl.nombre AS plan_nombre, pl.bng AS plan_bng, pl.precio AS price,
       pg_temp.uid('pmora:cli:' || l.n) AS client_id,
       pg_temp.uid('pmora:con:' || l.n) AS contract_id,
       pg_temp.uid('pmora:itm:' || l.n) AS item_id,
       pg_temp.uid('pmora:ins:' || l.n) AS inst_id,
       pg_temp.uid('pmora:ts:'  || l.n) AS ts_id,
       pg_temp.uid('pmora:sch:' || l.n) AS sched_id,
       pg_temp.uid('pmora:sub:' || l.n) AS sub_id,
       pg_temp.uid('pmora:frz:' || l.n) AS freeze_id,
       pg_temp.uid('pmora:tkt:' || l.n) AS ticket_id,
       pg_temp.uid('pmora:win:' || l.n) AS window_id,
       pg_temp.uid('pmora:inv:' || l.n || ':' || l.hist) AS cur_inv_id,
       (current_date + l.due_off) AS due_date,
       (current_date + l.due_off - 29) AS s_date,
       (l.cat NOT IN ('AL_DIA_PAGADA', 'CONGELADO')) AS abierta,
       (l.cat IN ('POR_CORTAR', 'EN_GRACIA', 'PROMESA_VIGENTE', 'PROMESA_INCUMPLIDA', 'SUSPENDIDO_MORA', 'SUSPENDIDO_PARCIAL', 'CONGELADO_CON_DEUDA')) AS con_aviso,
       (l.cat IN ('SUSPENDIDO_MORA', 'SUSPENDIDO_PARCIAL')) AS cortado,
       (l.cat IN ('CONGELADO', 'CONGELADO_CON_DEUDA')) AS congelado
  FROM _lote l CROSS JOIN _p p
  JOIN _plan pl ON pl.idx = l.plan_idx;

-- Reloj de corte con la misma regla del motor (buildClock): fin de gracia = vencimiento + 1 + gracia; con promesa vigente
-- el corte es a las 00:00 del dia siguiente a la promesa; si no, a la hora de corte configurada.
ALTER TABLE _c ADD COLUMN grace_until date, ADD COLUMN ext boolean, ADD COLUMN cut_date date, ADD COLUMN cut_at timestamptz, ADD COLUMN lifecycle text;
UPDATE _c SET grace_until = due_date + 1 + grace;
UPDATE _c SET ext = (cat = 'PROMESA_VIGENTE' AND grace_until <= current_date + prom_off);
UPDATE _c SET cut_date = CASE WHEN ext THEN current_date + prom_off + 1 ELSE grace_until END;
UPDATE _c SET cut_at = ((cut_date + CASE WHEN ext THEN time '00:00' ELSE cut_time END)::timestamp) AT TIME ZONE 'America/Bogota';
UPDATE _c SET lifecycle = CASE WHEN cortado THEN 'SUSPENDED'
                               WHEN NOT abierta OR cat = 'AL_DIA_VIGENTE' THEN 'ACTIVE'
                               WHEN current_date >= grace_until THEN 'IN_GRACE'
                               ELSE 'DUE' END;

-- ── 3. Clientes, contratos, items e instalaciones ───────────────────────────────────────────────────────────
INSERT INTO clients (id, "personType", "idType", "idNumber", zone, address, "firstName", "lastName", "fullName", email, "phoneNumber",
                     tenant_id, "municipalityId", "neighborhoodId", origin, "dataTreatmentAuthorized", "dataTreatmentAuthorizedAt")
SELECT client_id, 'individual', 'cc', cedula, 'urban', direccion, nombre, apellido, nombre || ' ' || apellido, email, tel,
       tenant_id, muni, barrio, 'ERP', true, now()
  FROM _c;

INSERT INTO contracts (id, tenant_id, "contractNumber", status, stratum, address, "clientId", "clientRef", signed, "metodoPago", "tipoPersona",
                       "serviceZone", "municipalityId", "neighborhoodId", "emailServicio", "celularServicio", "tipoContratacion", "tipoConexion",
                       "syncStatus", "genProyectoId", "tipoContratoId", "ivaType", "ivaPercentageApplied", "diasVencimiento",
                       "fechaInicioFacturacion", "installationDate", "fechaFirmaContrato", observations,
                       "freezeStatus", "freezeId", "freezeFechaInicio", "freezeFechaFin", "freezeRedEstado")
SELECT contract_id, tenant_id, num, 'INSTALLED', 2, direccion, client_id, client_id::text, true, 'EFECTIVO', 'natural',
       'urban', muni, barrio, email, tel, 'BANDA_ANCHA', 'FTTH',
       'NOT_REQUIRED', 1, 1, 'EXENTO', 0, 15,
       (s_date - make_interval(months => hist))::date, (s_date - make_interval(months => hist))::timestamptz, (s_date - make_interval(months => hist))::timestamptz,
       'PMORA|' || cat,
       CASE WHEN congelado THEN 'ACTIVO' ELSE 'NINGUNO' END,
       CASE WHEN congelado THEN freeze_id END,
       CASE WHEN congelado THEN current_date + frz_ini END,
       CASE WHEN congelado THEN current_date + frz_fin END,
       CASE WHEN congelado THEN 'CORTADO' END
  FROM _c;

INSERT INTO contract_items (id, contract_id, plan_id, price, quantity, "isActive", tenant_id)
SELECT item_id, contract_id, plan_id, price, 1, true, tenant_id FROM _c;

INSERT INTO installations (id, "contractId", "tenantId", status, "scheduledAt", "startedAt", "completedAt", "passedToOperationsAt")
SELECT inst_id, contract_id, tenant_id, 'INSTALLED',
       (s_date - make_interval(months => hist))::timestamptz, (s_date - make_interval(months => hist))::timestamptz,
       (s_date - make_interval(months => hist))::timestamptz, ((s_date - 2) - make_interval(months => hist))::timestamptz
  FROM _c;

-- ── 4. Servicio tecnico GPON: mismo SN, OLT, PON, IP e id svc_... que el servicio del simulador ──────────────
INSERT INTO technical_services (id, tenant_id, "contractRef", status, "connectionType", "installationId", "ontSn", "oltId",
                                frame, slot, port, "ontId", vlan, svlan, "ipAddress", "oltPath", "bngServiceId", "provisionedAt",
                                "rxPower", "txPower", "suspensionReason", "suspendedAt", "suspensionRefType", "suspensionRefId")
SELECT c.ts_id, c.tenant_id, c.contract_id::text,
       CASE WHEN c.cortado OR c.congelado THEN 'SUSPENDED' ELSE 'ACTIVE' END::technical_service_status,
       'FTTH_GPON', c.inst_id, c.sn, o.id,
       0, split_part(c.pon, '/', 2)::smallint, split_part(c.pon, '/', 3)::smallint, c.ont_id,
       100 + split_part(c.pon, '/', 2)::int * 16 + split_part(c.pon, '/', 3)::int, c.svlan, c.ip::inet, c.pon, c.bng,
       (c.s_date - make_interval(months => c.hist))::timestamptz,
       c.rx, 2.0,
       CASE WHEN c.cortado THEN 'ARREARS' WHEN c.congelado THEN 'TEMPORARY_FREEZE' END::technical_service_suspension_reason_enum,
       CASE WHEN c.cortado THEN c.cut_at WHEN c.congelado THEN (current_date + c.frz_ini)::timestamptz END,
       CASE WHEN c.cortado THEN 'SERVICE_SUBSCRIPTION' WHEN c.congelado THEN 'CONTRACT_FREEZE' END,
       CASE WHEN c.cortado THEN c.sub_id WHEN c.congelado THEN c.freeze_id END
  FROM _c c
  JOIN olts o ON o."tenantId" = c.tenant_id AND o.name = c.olt;

-- Sub-servicio INTERNET: la identidad de red que el motor usa para cortar y reconectar (sin el: NO_BNG_IDENTITY).
INSERT INTO sub_services (tenant_id, "technicalServiceId", type, status, details)
SELECT ts.tenant_id, ts.id, 'INTERNET', ts.status,
       jsonb_build_object('bngIp', host(ts."ipAddress"), 'bngRef', ts."bngServiceId", 'bngCvlan', ts.vlan, 'bngError', NULL,
                          'bngIface', 'vlan' || ts.vlan, 'bngSvlan', ts.svlan, 'onuState', 'ONLINE', 'provider', 'dtvsol-bng',
                          'bngPlanName', sp.bng_plan_name, 'bngServiceId', ts."bngServiceId", 'provisionedAt', ts."provisionedAt",
                          'provisionState', 'ACTIVE', 'bngServiceState', CASE WHEN ts.status = 'SUSPENDED' THEN 'suspended' ELSE 'active' END,
                          'bngServiceExisting', true)
  FROM technical_services ts
  JOIN contracts c ON c.id::text = ts."contractRef" AND c."contractNumber" LIKE 'PMORA-%'
  JOIN contract_items ci ON ci.contract_id = c.id
  JOIN service_plans sp ON sp.id = ci.plan_id;

-- MAC del servicio, igual a la que el BNG devuelve en "active": con ella el modulo mass-events (detector de caidas) asocia
-- cada servicio de la red con su contrato (ges_service_link_state se arma desde technical_services.mac + OLT + frame/slot/port).
UPDATE technical_services ts SET mac = v.mac
  FROM (VALUES
${contratos.map((c) => `    ('${c.sn}', '${macFor(c.sn)}')`).join(',\n')}
  ) AS v(sn, mac)
 WHERE ts."ontSn" = v.sn AND ts."contractRef" IN (SELECT id::text FROM contracts WHERE "contractNumber" LIKE 'PMORA-%');

-- ── 4b. Lo que deja una instalacion hecha a mano: acta inicial, ubicacion SERVICIO, OT de instalacion y puerto NAP ──
DO $$
DECLARE libres int; necesarios int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM alm_type_locations WHERE nombre = 'SERVICIO') THEN
    RAISE EXCEPTION 'Falta el tipo de ubicacion SERVICIO en alm_type_locations';
  END IF;
  SELECT count(*) INTO necesarios FROM _c;
  SELECT count(*) INTO libres FROM nap_ports np WHERE np."tenantId" = (SELECT tenant_id FROM _p) AND np.status = 'FREE';
  IF libres < necesarios THEN
    RAISE EXCEPTION 'Faltan puertos NAP libres: el lote necesita % y el tenant tiene %', necesarios, libres;
  END IF;
END $$;

INSERT INTO initial_acts (id, "contractId", ssid, "wifiPassword", observations, "tenantId")
SELECT pg_temp.uid('pmora:act:' || n), contract_id, 'PMORA-' || lpad(n::text, 4, '0'), 'pmora' || lpad(n::text, 4, '0'),
       'Acta inicial de prueba (lote PMORA)', tenant_id
  FROM _c;

INSERT INTO alm_locations (id, alm_type_locations_id, tenant_id, contract_id)
SELECT pg_temp.uid('pmora:loc:' || n), (SELECT id FROM alm_type_locations WHERE nombre = 'SERVICIO'), tenant_id, contract_id
  FROM _c;

INSERT INTO "orderWorks" (id, code, title, description, type, priority, status, "scheduledAt", "completedAt", address, "tenantsId", "customerId",
                          "installationId", "contractId", origin)
SELECT pg_temp.uid('pmora:ot:' || n), 'OT-PM' || lpad(n::text, 4, '0'), 'Instalacion del servicio (lote PMORA)',
       'OT de instalacion generada por el lote PMORA.', 'INSTALACIÓN'::"orderWorks_type_enum", 'NORMAL'::"orderWorks_priority_enum",
       'COMPLETADO'::"orderWorks_status_enum", (s_date - make_interval(months => hist))::timestamptz,
       (s_date - make_interval(months => hist))::timestamptz + interval '3 hours', direccion, tenant_id, client_id, inst_id, contract_id, 'OPERATIONS'
  FROM _c;

-- Un puerto NAP libre por contrato (en orden de caja y numero de puerto); el puerto pasa a OCCUPIED.
CREATE TEMP TABLE _nap ON COMMIT DROP AS
SELECT c.n, np.id AS port_id
  FROM (SELECT n, row_number() OVER (ORDER BY n) AS rn FROM _c) c
  JOIN (SELECT np.id, row_number() OVER (ORDER BY nb.name, np."portNumber") AS rn
          FROM nap_ports np JOIN nap_boxes nb ON nb.id = np."napBoxId"
         WHERE np."tenantId" = (SELECT tenant_id FROM _p) AND np.status = 'FREE') np ON np.rn = c.rn;

INSERT INTO contract_nap_ports (id, "technicalServiceID", "installationId", "napPortId", "assignedAt", status, "tenantId", "contractRef")
SELECT pg_temp.uid('pmora:nap:' || c.n), c.ts_id, c.inst_id, k.port_id, (c.s_date - make_interval(months => c.hist))::timestamp, 'ACTIVE', c.tenant_id, c.contract_id::text
  FROM _c c JOIN _nap k ON k.n = c.n;

UPDATE nap_ports SET status = 'OCCUPIED' WHERE id IN (SELECT port_id FROM _nap);

-- ── 5. Ciclo de facturacion ─────────────────────────────────────────────────────────────────────────────────
-- El periodo vigente empieza 29 dias antes de su vencimiento; la factura siguiente se emite despues de hoy.
INSERT INTO billing_schedules (id, tenant_id, contract_id, template_id, anchor_date, mode, next_period_index, next_period_start, next_period_end,
                               next_issue_on, cutover_period_start, last_billed_period_start, service_activated_on, origin, activation_evidence)
SELECT sched_id, tenant_id, contract_id, template_id,
       (s_date - make_interval(months => hist))::date, 'ACTIVE', hist + 1,
       (s_date + interval '1 month')::date, (s_date + interval '2 months' - interval '1 day')::date,
       (s_date + interval '1 month' + interval '15 days')::date,
       (s_date - make_interval(months => hist))::date, s_date, (s_date - make_interval(months => hist))::date, 'ERP',
       jsonb_build_object('rule', 'MAX_RED_ACTA', 'schemaVersion', 1, 'connectionType', 'FTTH_GPON', 'seed', 'PMORA')
  FROM _c;

-- ── 6. Facturas: 1 o 2 de historial (pagadas) y la vigente segun la categoria ───────────────────────────────
CREATE TEMP TABLE _inv ON COMMIT DROP AS
SELECT c.n, c.num, c.tenant_id, c.contract_id, c.client_id, c.sched_id, c.item_id, c.cat, c.email, c.plan_nombre, c.price, c.grace, c.min_notice,
       k AS idx, (k = c.hist) AS vigente,
       pg_temp.uid('pmora:inv:' || c.n || ':' || k) AS inv_id,
       (c.s_date - make_interval(months => c.hist - k))::date AS s_k,
       CASE WHEN k = c.hist THEN c.due_date ELSE (c.s_date - make_interval(months => c.hist - k))::date + 29 END AS due_k,
       CASE WHEN k < c.hist THEN 'PAID'
            WHEN c.cat IN ('AL_DIA_PAGADA', 'CONGELADO') THEN 'PAID'
            WHEN c.cat = 'AL_DIA_VIGENTE' THEN 'PENDING'
            WHEN c.cat = 'SUSPENDIDO_PARCIAL' THEN 'PARTIAL'
            ELSE 'OVERDUE' END AS st
  FROM _c c
 CROSS JOIN LATERAL generate_series(0, c.hist) k;
ALTER TABLE _inv ADD COLUMN pagado numeric, ADD COLUMN saldo numeric, ADD COLUMN pago_at timestamptz;
UPDATE _inv SET pagado = CASE st WHEN 'PAID' THEN price WHEN 'PARTIAL' THEN price / 2 ELSE 0 END;
UPDATE _inv SET saldo = price - pagado;
UPDATE _inv SET pago_at = CASE st WHEN 'PAID' THEN ((s_k + 3) + time '10:00')::timestamp AT TIME ZONE 'America/Bogota'
                                  WHEN 'PARTIAL' THEN ((due_k - 1) + time '10:00')::timestamp AT TIME ZONE 'America/Bogota' END;

INSERT INTO bill_invoice (id, tenant_id, client_id, contract_id, invoice_number, payment_reference, year, month, issue_date, due_date, status,
                          subtotal, tax_total, total, balance, is_pos, source, billing_schedule_id, period_index, periodo_inicio, periodo_fin,
                          cut_date, issued_at, delivered_at, paid_at, document_type, fiscal_status, metadata)
SELECT inv_id, tenant_id, client_id, contract_id, 'INT-PM' || lpad(n::text, 4, '0') || '-' || idx, 'INT-PM' || lpad(n::text, 4, '0') || '-' || idx,
       extract(year FROM s_k)::int, extract(month FROM s_k)::int, s_k, due_k, st::bill_invoice_status_enum,
       price, 0, price, saldo, false, 'NATIVE', sched_id, idx, s_k, (s_k + interval '1 month' - interval '1 day')::date,
       (s_k + interval '1 month' - interval '1 day')::date,
       (s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour',
       CASE WHEN st = 'PAID' THEN pago_at END, 'INTERNAL', 'NOT_REQUIRED',
       jsonb_build_object('engine', 'native-v1', 'seed', 'PMORA', 'terms', jsonb_build_object(
         'graceDays', grace, 'billingMode', 'ADVANCE', 'monthEndRule', 'CLAMP_TO_MONTH_END', 'minNoticeDays', min_notice,
         'issueOffsetDays', 15, 'paymentTermDays', 30))
  FROM _inv;

INSERT INTO bill_invoice_item (invoice_id, description, quantity, unit_price, total_amount, tax_amount, discount_amount, contract_item_id, metadata)
SELECT inv_id, plan_nombre, 1, price, price, 0, 0, item_id, jsonb_build_object('kind', 'SERVICE', 'oneTime', false, 'taxRate', 0, 'sourceId', item_id)
  FROM _inv;

INSERT INTO bill_invoice_tax (invoice_id, tax_code, name, rate, base_amount, tax_amount, included)
SELECT inv_id, 'IVA', 'IVA 0%', 0, price, 0, true FROM _inv;

INSERT INTO invoice_deliveries (tenant_id, invoice_id, channel, recipient, subject, message_id, status, sent_at, delivered_at, last_event, created_at, updated_at)
SELECT tenant_id, inv_id, 'EMAIL', email, 'Documento de cobro de servicios INT-PM' || lpad(n::text, 4, '0') || '-' || idx,
       'pmora-' || n || '-' || idx, 'DELIVERED',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour', 'delivered',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour',
       ((s_k + time '08:00')::timestamp AT TIME ZONE 'America/Bogota') + interval '1 hour'
  FROM _inv;

-- Recibos y pagos de las facturas pagadas (y del abono de las parciales).
INSERT INTO bill_receipt (id, tenant_id, client_id, invoice_id, receipt_number, receipt_date, status, total_amount, notes, "createdAt", "updatedAt", contract_id)
SELECT pg_temp.uid('pmora:rec:' || n || ':' || idx), tenant_id, client_id, inv_id, 'PMREC-' || lpad(n::text, 4, '0') || '-' || idx,
       (pago_at AT TIME ZONE 'America/Bogota')::date, 'POSTED', pagado, 'Pago de prueba (lote PMORA)', pago_at, pago_at, contract_id
  FROM _inv WHERE pagado > 0;

INSERT INTO bill_payment (tenant_id, invoice_id, receipt_id, amount, payment_date, method, reference, status, "createdAt", "updatedAt")
SELECT tenant_id, inv_id, pg_temp.uid('pmora:rec:' || n || ':' || idx), pagado, pago_at, 'EFECTIVO', 'PMREC-' || lpad(n::text, 4, '0') || '-' || idx,
       'SUCCESS', pago_at, pago_at
  FROM _inv WHERE pagado > 0;

-- ── 7. Suscripcion del motor de mora (control_plane SINERGY) ────────────────────────────────────────────────
INSERT INTO service_subscriptions (id, tenant_id, contract_ref, contract_id, lifecycle_status, billing_type, control_plane, current_invoice_id,
                                   due_date, grace_until, scheduled_cut_at, network_desired_state, network_sync_status, last_network_action_at,
                                   suspended_at, last_transition_at, active, created_at, updated_at)
SELECT sub_id, tenant_id, contract_id::text, contract_id, lifecycle::lifecycle_status_enum, 'POSTPAGO_VENCIDO', 'SINERGY', cur_inv_id,
       CASE WHEN abierta THEN due_date END, CASE WHEN abierta THEN grace_until END, CASE WHEN abierta THEN cut_at END,
       CASE WHEN cortado THEN 'CUT' ELSE 'FULL' END::network_desired_state_enum, 'SYNCED',
       CASE WHEN cortado THEN cut_at END, CASE WHEN cortado THEN cut_at END,
       CASE WHEN cortado THEN cut_at ELSE (s_date - make_interval(months => hist))::timestamptz END, true,
       (s_date - make_interval(months => hist))::timestamptz, now()
  FROM _c;

-- Preaviso de suspension ya enviado (7 dias antes del vencimiento), para las categorias que lo tienen.
INSERT INTO notification_dispatches (tenant_id, subscription_id, contract_ref, tipo, canal, target, rendered_subject, rendered_body, body_hash,
                                     status, sent_at, provider_message_id, related_period, invoice_ref, created_at)
SELECT tenant_id, sub_id, contract_id::text, 'SUSPENSION_NOTICE', 'EMAIL', email,
       'Aviso previo de suspension del servicio - Contrato ' || num, 'Aviso de prueba generado por el lote PMORA.',
       md5(num) || md5(num || 'aviso'), 'SENT',
       ((due_date - 7) + time '09:00')::timestamp AT TIME ZONE 'America/Bogota', 'pmora-aviso-' || n,
       to_char(due_date, 'YYYY-MM-DD'), cur_inv_id::text, ((due_date - 7) + time '09:00')::timestamp AT TIME ZONE 'America/Bogota'
  FROM _c WHERE con_aviso;

-- ── 8. Promesas de pago ─────────────────────────────────────────────────────────────────────────────────────
INSERT INTO billing_payment_promises (tenant_id, contract_id, invoice_id, promised_on, amount, status, notes, resolved_at, created_at, updated_at)
SELECT tenant_id, contract_id, cur_inv_id, current_date + prom_off, price,
       CASE cat WHEN 'PROMESA_VIGENTE' THEN 'PENDING' ELSE 'BROKEN' END::billing_payment_promise_status_enum,
       'Promesa de prueba (lote PMORA)', CASE cat WHEN 'PROMESA_INCUMPLIDA' THEN now() END, now() - interval '5 days', now() - interval '5 days'
  FROM _c WHERE cat IN ('PROMESA_VIGENTE', 'PROMESA_INCUMPLIDA');

-- ── 9. Ventana sin servicio del corte por mora ──────────────────────────────────────────────────────────────
INSERT INTO service_suspension_events (id, tenant_id, contract_ref, contract_id, tipo, fecha_inicio, fecha_fin, motivo, fuente, created_at)
SELECT window_id, tenant_id, contract_id::text, contract_id, 'SUSPENSION_MORA', (cut_at AT TIME ZONE 'America/Bogota')::date, NULL,
       'Corte automatico por mora - control de ciclo de vida.', 'LIFECYCLE', cut_at
  FROM _c WHERE cortado;

-- Bitacora legal del corte: la intencion y la confirmacion de la red.
INSERT INTO subscription_lifecycle_events (tenant_id, subscription_id, contract_ref, contract_id, from_status, to_status, trigger, network_action,
                                           network_action_result, reason, metadata, created_at)
SELECT tenant_id, sub_id, contract_id::text, contract_id, 'IN_GRACE', 'SUSPENDED', 'CUT_EXECUTED', 'SUSPEND', 'PENDING',
       'Corte por mora (datos de prueba del lote PMORA).', jsonb_build_object('seed', 'PMORA', 'controlPlane', 'SINERGY'), cut_at
  FROM _c WHERE cortado;

INSERT INTO subscription_lifecycle_events (tenant_id, subscription_id, contract_ref, contract_id, from_status, to_status, trigger, network_action,
                                           network_action_result, reason, metadata, created_at)
SELECT tenant_id, sub_id, contract_id::text, contract_id, 'IN_GRACE', 'SUSPENDED', 'NETWORK_CONFIRMED', 'SUSPEND', 'SUCCESS',
       'Corte aplicado en el BNG (datos de prueba del lote PMORA).', jsonb_build_object('seed', 'PMORA', 'networkOutcome', 'CONFIRMED'), cut_at + interval '1 minute'
  FROM _c WHERE cortado;

-- ── 10. Congelamientos (SAC): ticket, ventana, congelamiento activo con la red ya cortada ───────────────────
INSERT INTO tickets (id, radicado, titulo, descripcion, tipo, prioridad, estado, origen, tenant_id, area_id, cliente_id, "contractId", "tiposCambioSac")
SELECT ticket_id, 'PMORA-TKT-' || lpad(n::text, 4, '0'), 'Congelamiento temporal (lote PMORA)',
       'Congelamiento de prueba generado por el lote PMORA.', 'cambioCondicionesSac', 'media', 'en_gestion', 'sistema',
       tenant_id, area_id, client_id, contract_id, ARRAY['CONGELAMIENTO_TEMPORAL']
  FROM _c WHERE congelado;

INSERT INTO service_suspension_events (id, tenant_id, contract_ref, contract_id, tipo, fecha_inicio, fecha_fin, motivo, fuente, created_at)
SELECT window_id, tenant_id, contract_id::text, contract_id, 'SUSPENSION_TEMPORAL', current_date + frz_ini, current_date + frz_fin,
       'Congelamiento temporal (lote PMORA).', 'SAC', (current_date + frz_ini)::timestamptz
  FROM _c WHERE congelado;

INSERT INTO contract_freezes (id, "tenantId", "ticketId", "contractId", "fechaInicio", "fechaFin", estado, motivo, "suspensionEventId", "ejecutadoEn",
                              "redEstado", "redDriver", "redIntentos", "redCortadaEn")
SELECT freeze_id, tenant_id, ticket_id, contract_id, current_date + frz_ini, current_date + frz_fin, 'ACTIVO', 'Congelamiento de prueba (lote PMORA)',
       window_id, (current_date + frz_ini)::timestamptz, 'CORTADO', 'BNG_GPON', 1, (current_date + frz_ini)::timestamptz
  FROM _c WHERE congelado;

-- ── 11. Resumen ─────────────────────────────────────────────────────────────────────────────────────────────
\\echo
\\echo '== Lote creado (contratos por categoria y estado del motor) =='
SELECT split_part(c.observations, '|', 2) AS categoria, s.lifecycle_status AS estado_motor, s.network_desired_state AS red_deseada,
       ts.status AS servicio_tecnico, count(*) AS contratos
  FROM contracts c
  JOIN service_subscriptions s ON s.contract_id = c.id
  JOIN technical_services ts ON ts."contractRef" = c.id::text
 WHERE c."contractNumber" LIKE 'PMORA-%'
 GROUP BY 1, 2, 3, 4 ORDER BY 1, 2;

\\echo
\\echo '== Registros relacionados creados (esperado: uno por contrato) =='
SELECT (SELECT count(*) FROM contracts WHERE "contractNumber" LIKE 'PMORA-%') AS contratos,
       (SELECT count(*) FROM installations i JOIN contracts c ON c.id = i."contractId" WHERE c."contractNumber" LIKE 'PMORA-%') AS instalaciones,
       (SELECT count(*) FROM initial_acts a JOIN contracts c ON c.id = a."contractId" WHERE c."contractNumber" LIKE 'PMORA-%') AS actas,
       (SELECT count(*) FROM alm_locations l JOIN contracts c ON c.id = l.contract_id WHERE c."contractNumber" LIKE 'PMORA-%') AS ubicaciones,
       (SELECT count(*) FROM "orderWorks" o WHERE o.code LIKE 'OT-PM%') AS ot_instalacion,
       (SELECT count(*) FROM contract_nap_ports n JOIN contracts c ON c.id::text = n."contractRef" WHERE c."contractNumber" LIKE 'PMORA-%') AS puertos_nap,
       (SELECT count(*) FROM billing_schedules b JOIN contracts c ON c.id = b.contract_id WHERE c."contractNumber" LIKE 'PMORA-%') AS ciclos,
       (SELECT count(*) FROM service_subscriptions s JOIN contracts c ON c.id = s.contract_id WHERE c."contractNumber" LIKE 'PMORA-%') AS suscripciones;

\\echo
\\echo '== Contratos por OLT y PON =='
SELECT o.name AS olt, ts."oltPath" AS pon, count(*) AS contratos
  FROM contracts c JOIN technical_services ts ON ts."contractRef" = c.id::text JOIN olts o ON o.id = ts."oltId"
 WHERE c."contractNumber" LIKE 'PMORA-%' GROUP BY 1, 2 ORDER BY 1, 2;

\\if :{?simular}
  \\echo
  \\echo 'SIMULACION: todo se deshizo (ROLLBACK). Quite -v simular=1 para crear el lote.'
  ROLLBACK;
\\else
  COMMIT;
  \\echo
  \\echo 'Lote creado en el ERP. Si lo aplico a mano, falta el simulador: node M3-cargar-simulador.mjs --solo-simulador'
\\endif
`;

writeFileSync(join(aqui, 'M1-crear-lote.sql'), sql);

// ── Informe ─────────────────────────────────────────────────────────────────────────────────────────────────
console.log(`Contratos: ${contratos.length} (semilla ${SEMILLA})`);
for (const [i, c] of CATEGORIAS.entries()) console.log(`  ${c.cat.padEnd(20)} ${String(cuentas[i]).padStart(4)}   ${c.espera}`);
if (contratos.length > ORDEN_NOMBRES.length) console.log(`Aviso: hay ${ORDEN_NOMBRES.length} nombres y ${contratos.length} contratos; ${contratos.length - ORDEN_NOMBRES.length} nombres se repiten (agregue gente en M0-nombres.mjs).`);
console.log('Escritos: M1-crear-lote.sql y M2-servicios-simulador.json');
