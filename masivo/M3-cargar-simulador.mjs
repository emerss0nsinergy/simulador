// M3. Carga el lote PMORA completo: primero el ERP (M1-crear-lote.sql: clientes, contratos, instalacion, servicio tecnico,
// acta, OT de instalacion, puerto NAP, ciclo de facturacion, facturas, suscripcion del motor de mora...) y despues el
// simulador del BNG (M2-servicios-simulador.json), un servicio por contrato PMORA. Cada servicio del simulador queda con el
// mismo SN, OLT, PON, IP e id svc_... que el servicio tecnico del ERP.
// Es repetible: si el lote ya esta en el ERP lo omite, y en el simulador solo agrega lo que falte (SN existente = "ya existia").
// Nunca borra nada del ERP; el borrado de todo el lote es M7-borrar-lote.sh.
//
// Uso (Git Bash, en esta carpeta; el simulador debe estar levantado y el contenedor del ERP en marcha):
//   node M3-cargar-simulador.mjs                carga el lote en el ERP y en el simulador
//   node M3-cargar-simulador.mjs --simular      prueba la carga del ERP y la deshace (ROLLBACK); no toca el simulador
//   node M3-cargar-simulador.mjs --solo-erp     solo el ERP
//   node M3-cargar-simulador.mjs --solo-simulador   solo el simulador
//   node M3-cargar-simulador.mjs --estado       cuenta el lote en el ERP y en el simulador, por categoria y estado
//   node M3-cargar-simulador.mjs --borrar       elimina del simulador los servicios del lote (el ERP se limpia con M7-borrar-lote.sh)
// Opciones: --url http://127.0.0.1:8090   --key <llave>   (por defecto SIM_API_KEY o la llave local del simulador)
//           --tenant <slug>   tenant del ERP (por defecto sinergy)
//           ERP_DB_CONTAINER, ERP_DB_USER, ERP_DB_NAME: contenedor y base del ERP (por defecto los de desarrollo)

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const valor = (nombre, def) => {
  const i = args.indexOf(`--${nombre}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const URL_BASE = valor('url', process.env.SIM_URL ?? 'http://127.0.0.1:8090').replace(/\/$/, '');
const LLAVE = valor('key', process.env.SIM_API_KEY ?? 'sim-bng-local-key');
const TENANT = valor('tenant', 'sinergy');
const ERP_CONTENEDOR = process.env.ERP_DB_CONTAINER ?? 'erpsinergy-backend-postgres';
const ERP_USUARIO = process.env.ERP_DB_USER ?? 'erp_user';
const ERP_BASE = process.env.ERP_DB_NAME ?? 'erp_sinergy';
const lote = JSON.parse(readFileSync(join(aqui, 'M2-servicios-simulador.json'), 'utf8'));

async function sim(metodo, ruta, cuerpo) {
  const r = await fetch(`${URL_BASE}/__sim${ruta}`, {
    method: metodo,
    headers: { 'X-API-Key': LLAVE, 'Content-Type': 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

async function conexion() {
  try {
    const r = await sim('GET', '/estado');
    if (r.status === 401) throw new Error('llave rechazada (use --key o SIM_API_KEY)');
    if (!r.json.ok) throw new Error(`respuesta inesperada (${r.status})`);
  } catch (e) {
    console.error(`No se pudo hablar con el simulador en ${URL_BASE}: ${e.message}`);
    process.exit(1);
  }
}

/** Ejecuta psql dentro del contenedor del ERP; `sql` va por la entrada estandar. */
function erp(sql, extra = []) {
  const r = spawnSync('docker', ['exec', '-i', ERP_CONTENEDOR, 'psql', '-U', ERP_USUARIO, '-d', ERP_BASE, '-v', 'ON_ERROR_STOP=1', ...extra], {
    input: sql,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return { ok: r.status === 0, salida: r.stdout ?? '', error: `${r.stderr ?? ''}${r.error ? ` ${r.error.message}` : ''}`.trim() };
}

function salirErp(mensaje, detalle) {
  console.error(`ERP: ${mensaje}`);
  if (detalle) console.error(detalle.split('\n').slice(-15).join('\n'));
  process.exit(3);
}

/** Cuantos contratos PMORA hay en el ERP. Si no puede consultar, termina con el motivo. */
function contratosEnErp() {
  const r = erp('SELECT count(*) FROM contracts WHERE "contractNumber" LIKE \'PMORA-%\';', ['-At']);
  if (!r.ok) salirErp(`no se pudo consultar la base (contenedor ${ERP_CONTENEDOR}). Esta en marcha Docker?`, r.error);
  return Number(r.salida.trim());
}

/** Aplica M1-crear-lote.sql en el ERP; con `simular` lo deshace al final. */
function cargarErp(simular) {
  const existentes = contratosEnErp();
  if (existentes > 0) {
    if (existentes === lote.cantidad) {
      console.log(`ERP: el lote ya existe (${existentes} contratos PMORA); se omite.`);
      return;
    }
    salirErp(
      `hay ${existentes} contratos PMORA pero M2-servicios-simulador.json trae ${lote.cantidad}. ` +
        'Borre el lote con "CANTIDAD=<n> bash M7-borrar-lote.sh SI" (n = los que hay en el ERP) y vuelva a cargar.',
    );
  }
  const extra = ['-v', `tenant=${TENANT}`, ...(simular ? ['-v', 'simular=1'] : [])];
  const r = erp(readFileSync(join(aqui, 'M1-crear-lote.sql'), 'utf8'), extra);
  if (!r.ok) salirErp('la carga fallo y se deshizo completa (nada quedo a medias).', `${r.error}\n${r.salida}`);
  const resumen = r.salida.slice(r.salida.indexOf('== Lote creado'));
  console.log(resumen.trim());
  console.log(simular ? '\nERP: simulacion correcta; no se guardo nada.' : `\nERP: lote creado (${lote.cantidad} contratos).`);
}

/** Todos los servicios del lote que hay en el simulador (por el numero de contrato PMORA-). */
async function delLote() {
  const filas = [];
  for (let offset = 0; ; offset += 1000) {
    const { json } = await sim('GET', `/servicios?q=PMORA-&limit=1000&offset=${offset}`);
    filas.push(...(json.services ?? []));
    if (!json.services?.length || filas.length >= (json.total ?? 0)) break;
  }
  return filas.filter((s) => /^PMORA-/.test(s.contract ?? ''));
}

/** Verifica antes de tocar nada que el simulador tiene las OLT del lote. */
async function verificarOltsSimulador() {
  const olts = (await sim('GET', '/olts')).json.olts?.map((o) => o.name) ?? [];
  for (const nombre of new Set(lote.servicios.map((s) => s.olt))) {
    if (!olts.includes(nombre)) {
      console.error(`Falta la OLT ${nombre} en el simulador: creela en el panel (pestana OLT) y vuelva a ejecutar.`);
      process.exit(1);
    }
  }
}

async function cargarSimulador() {
  const planes = (await sim('GET', '/planes')).json.planes?.map((p) => p.name) ?? [];
  for (const p of lote.planes) {
    if (!planes.includes(p.name)) console.log(`Plan ${p.name}: ${(await sim('POST', '/planes', p)).status === 201 ? 'creado' : 'no se pudo crear'}`);
  }

  let creados = 0;
  let existentes = 0;
  const errores = [];
  for (const s of lote.servicios) {
    const { categoria, contrato, svc, ...cuerpo } = s;
    const r = await sim('POST', '/servicios', cuerpo);
    if (r.status === 201) {
      creados++;
      if (r.json.service?.id !== svc) errores.push(`${contrato}: el id svc_ del simulador (${r.json.service?.id}) no coincide con el esperado (${svc})`);
    } else if (r.status === 409 && /ya tiene servicio/i.test(r.json.error ?? '')) existentes++;
    else errores.push(`${contrato}: ${r.status} ${r.json.error ?? JSON.stringify(r.json)}`);
  }
  console.log(`Simulador: servicios creados: ${creados} | ya existian: ${existentes} | con error: ${errores.length}`);
  for (const e of errores.slice(0, 20)) console.log(`  ! ${e}`);
  if (errores.length) process.exit(2);
}

async function cargar() {
  const soloErp = args.includes('--solo-erp');
  const soloSim = args.includes('--solo-simulador');
  const simular = args.includes('--simular');
  if (soloErp && soloSim) {
    console.error('--solo-erp y --solo-simulador no se pueden combinar.');
    process.exit(1);
  }
  // Primero lo que solo lee: asi un faltante del simulador no deja el ERP cargado a medias.
  if (!soloErp) await verificarOltsSimulador();
  if (!soloSim) cargarErp(simular);
  if (simular) return;
  if (!soloErp) await cargarSimulador();
  if (!soloErp && !soloSim) console.log('\nLote completo en el ERP y en el simulador. Estado: node M3-cargar-simulador.mjs --estado');
}

async function borrar() {
  const filas = await delLote();
  let n = 0;
  for (const s of filas) if ((await sim('DELETE', `/servicios/${encodeURIComponent(s.id)}`)).status === 200) n++;
  console.log(`Servicios del lote eliminados del simulador: ${n} de ${filas.length}`);
  console.log('El ERP no se toca: para borrar contratos, servicios tecnicos y demas use M7-borrar-lote.sh.');
}

function estadoErp() {
  const r = erp(
    `SELECT split_part(c.observations, '|', 2) AS categoria, s.lifecycle_status AS estado_motor, s.network_desired_state AS red_deseada,
            ts.status AS servicio_tecnico, count(*) AS contratos
       FROM contracts c
       JOIN service_subscriptions s ON s.contract_id = c.id
       JOIN technical_services ts ON ts."contractRef" = c.id::text
      WHERE c."contractNumber" LIKE 'PMORA-%'
      GROUP BY 1, 2, 3, 4 ORDER BY 1, 2;
     SELECT (SELECT count(*) FROM contracts WHERE "contractNumber" LIKE 'PMORA-%') AS contratos,
            (SELECT count(*) FROM "orderWorks" WHERE code LIKE 'OT-PM%') AS ot_instalacion,
            (SELECT count(*) FROM contract_nap_ports n JOIN contracts c ON c.id::text = n."contractRef" WHERE c."contractNumber" LIKE 'PMORA-%' AND n.status = 'ACTIVE') AS puertos_nap,
            (SELECT count(*) FROM billing_schedules b JOIN contracts c ON c.id = b.contract_id WHERE c."contractNumber" LIKE 'PMORA-%') AS ciclos,
            (SELECT count(*) FROM bill_invoice i JOIN contracts c ON c.id = i.contract_id WHERE c."contractNumber" LIKE 'PMORA-%') AS facturas;`,
    ['-P', 'pager=off'],
  );
  if (!r.ok) salirErp('no se pudo consultar el estado.', r.error);
  console.log(`ERP (lote en la base ${ERP_BASE}):\n${r.salida.trim()}\n`);
}

async function estadoSimulador() {
  const filas = await delLote();
  const categoria = new Map(lote.servicios.map((s) => [s.contrato, s.categoria]));
  const esperado = new Map(lote.servicios.map((s) => [s.contrato, s.state]));
  const tabla = new Map();
  const distintos = [];
  for (const s of filas) {
    const cat = categoria.get(s.contract) ?? '(otro)';
    const fila = tabla.get(cat) ?? { active: 0, suspended: 0, otros: 0 };
    if (s.state === 'active') fila.active++;
    else if (s.state === 'suspended') fila.suspended++;
    else fila.otros++;
    tabla.set(cat, fila);
    if (esperado.get(s.contract) !== s.state) distintos.push(`${s.contract} (${cat}): inicial ${esperado.get(s.contract)}, ahora ${s.state}`);
  }
  console.log(`Simulador: servicios del lote ${filas.length} de ${lote.servicios.length}\n`);
  console.log('categoria'.padEnd(22) + 'activos'.padStart(9) + 'suspendidos'.padStart(13) + 'otros'.padStart(8));
  for (const c of [...new Set(lote.servicios.map((s) => s.categoria))]) {
    const f = tabla.get(c) ?? { active: 0, suspended: 0, otros: 0 };
    console.log(c.padEnd(22) + String(f.active).padStart(9) + String(f.suspended).padStart(13) + String(f.otros).padStart(8));
  }
  const total = [...tabla.values()].reduce((a, f) => ({ active: a.active + f.active, suspended: a.suspended + f.suspended, otros: a.otros + f.otros }), { active: 0, suspended: 0, otros: 0 });
  console.log('TOTAL'.padEnd(22) + String(total.active).padStart(9) + String(total.suspended).padStart(13) + String(total.otros).padStart(8));
  console.log(`\nCambiaron respecto de la carga inicial: ${distintos.length}`);
  for (const d of distintos.slice(0, 60)) console.log(`  ${d}`);
  if (distintos.length > 60) console.log(`  ... y ${distintos.length - 60} mas`);
}

await conexion();
if (args.includes('--estado')) {
  estadoErp();
  await estadoSimulador();
} else if (args.includes('--borrar')) await borrar();
else await cargar();
