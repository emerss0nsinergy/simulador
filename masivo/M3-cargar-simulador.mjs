// M3. Carga en el simulador del BNG los servicios del lote (M2-servicios-simulador.json), uno por contrato PMORA.
// Cada servicio queda con el mismo SN, OLT, PON, IP e id svc_... que el servicio tecnico creado por M1 en el ERP.
// No borra nada que ya exista en el simulador: solo agrega (si el SN ya esta, lo cuenta como existente).
//
// Uso (Git Bash, en esta carpeta; el simulador debe estar levantado):
//   node M3-cargar-simulador.mjs                carga el lote
//   node M3-cargar-simulador.mjs --estado       cuenta los servicios del lote en el simulador por categoria y estado
//   node M3-cargar-simulador.mjs --borrar       elimina del simulador los servicios del lote
// Opciones: --url http://127.0.0.1:8080   --key <llave>   (por defecto SIM_API_KEY o la llave local del simulador)

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const valor = (nombre, def) => {
  const i = args.indexOf(`--${nombre}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const URL_BASE = valor('url', process.env.SIM_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const LLAVE = valor('key', process.env.SIM_API_KEY ?? 'sim-bng-local-key');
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

async function cargar() {
  const olts = (await sim('GET', '/olts')).json.olts?.map((o) => o.name) ?? [];
  for (const nombre of new Set(lote.servicios.map((s) => s.olt))) {
    if (!olts.includes(nombre)) {
      console.error(`Falta la OLT ${nombre} en el simulador: creela en el panel (pestana OLT) y vuelva a ejecutar.`);
      process.exit(1);
    }
  }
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
  console.log(`Servicios creados: ${creados} | ya existian: ${existentes} | con error: ${errores.length}`);
  for (const e of errores.slice(0, 20)) console.log(`  ! ${e}`);
  if (errores.length) process.exit(2);
}

async function borrar() {
  const filas = await delLote();
  let n = 0;
  for (const s of filas) if ((await sim('DELETE', `/servicios/${encodeURIComponent(s.id)}`)).status === 200) n++;
  console.log(`Servicios del lote eliminados del simulador: ${n} de ${filas.length}`);
}

async function estado() {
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
  console.log(`Servicios del lote en el simulador: ${filas.length} de ${lote.servicios.length}\n`);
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
if (args.includes('--estado')) await estado();
else if (args.includes('--borrar')) await borrar();
else await cargar();
