import { api, app, closeModal, esc, hooks, icon, ICONS, ONT_CAUSAS, openModal, toast } from './core.js';
import { FAULT_ACTIONS } from './views/fallos.js';

// Ventanas de captura y su envio.

const field = (label, name, extra = '', cls = '') => `<label class="f ${cls}">${label}<input name="${name}" ${extra}></label>`;
const options = (items, sel) => items.map((v) => `<option ${v === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
const buttons = (label) => `<div id="formerr"></div><div class="actions"><button class="btn" type="button" data-act="close">Cancelar</button><button class="btn pri">${label}</button></div>`;

// Las OLT del ultimo formulario abierto: de su chasis salen los PON que se pueden elegir.
let chassisByOlt = new Map();

/** Selector de PON de una OLT: una opcion por puerto real del chasis, agrupadas por tarjeta. */
const ponOptions = (olt, auto) => {
  const o = chassisByOlt.get(olt);
  const groups = (o?.puertos ?? []).map((ports, slot) => `<optgroup label="Slot ${slot}">${ports.map((p) =>
    `<option value="${p.pon}">${p.pon}${p.servicios ? ` (${p.servicios} servicios)` : ''}</option>`).join('')}</optgroup>`).join('');
  return (auto ? '<option value="">Automatico</option>' : '') + groups;
};

/** Vuelve a llenar el selector de PON cuando cambia la OLT elegida. */
export function fillPons(form) {
  const sel = form.querySelector('select[name=pon]');
  if (sel) sel.innerHTML = ponOptions(form.elements.olt.value, !sel.required);
}

export async function formServicio() {
  const [{ olts }, { planes }] = await Promise.all([api('/olts'), api('/planes')]);
  chassisByOlt = new Map(olts.map((o) => [o.name, o]));
  openModal('Nuevo servicio', `<form data-form="servicio"><div class="fields">
    ${field('SN de la ONT *', 'sn', 'required placeholder="HWTC1A2B3C4D o 16 hex" class="mono"', 'full')}
    <label class="f">OLT *<select name="olt" required>${options(olts.map((o) => o.name))}</select></label>
    <label class="f">Plan *<select name="plan" required>${options(planes.map((p) => p.name))}</select></label>
    ${field('IP (opcional)', 'ip', 'placeholder="100.64.0.10"')}
    <label class="f">PON (opcional)<select name="pon">${ponOptions(olts[0]?.name, true)}</select></label>
    ${field('Nombre', 'name')}${field('Contrato', 'contract')}
    ${field('ONT id (opcional)', 'ont_id', 'type="number" min="0" max="127"')}
    <label class="f">Estado<select name="state"><option value="active">Activo</option><option value="suspended">Suspendido</option><option value="error">Error</option><option value="adopted">Adoptado</option></select></label>
    <label class="switch full"><input type="checkbox" name="online" checked>En linea</label>
  </div>${buttons('Crear')}</form>`);
}

export function formInstantanea() {
  openModal('Guardar instantanea', `<form data-form="instantanea"><div class="fields">
    ${field('Nombre *', 'nombre', 'required pattern="[a-z0-9_]{2,40}" placeholder="antes_de_migrar" class="mono"', 'full')}
    ${field('Etiqueta', 'etiqueta', 'placeholder="Opcional"', 'full')}
    <label class="switch"><input type="checkbox" name="reemplazar">Reemplazar si existe</label>
    <label class="switch"><input type="checkbox" name="incluir_bitacora">Incluir bitacora</label>
  </div>${buttons('Guardar')}</form>`);
}

export function formOlt() {
  openModal('Nueva OLT', `<form data-form="olt"><div class="fields">
    ${field('Nombre *', 'name', 'required placeholder="OLT-PRUEBA-01"', 'full')}
    ${field('Fabricante', 'vendor', 'placeholder="huawei"')}
    <label class="f">Chasis<select name="chassis">${options(['MA5800-X2', 'MA5800-X7', 'MA5800-X15'], 'MA5800-X7')}</select></label>
    <label class="f">Puertos PON por tarjeta<select name="ports">${options(['16', '8'])}</select></label>
    ${field('Host', 'host', 'placeholder="10.255.0.50"')}${field('S-VLAN', 'svlan', 'type="number" min="1" max="4094"')}
    <label class="switch"><input type="checkbox" name="readonly">Solo lectura</label>
  </div>${buttons('Crear')}</form>`);
}

export function formPlan() {
  openModal('Nuevo plan', `<form data-form="plan"><div class="fields">
    ${field('Nombre *', 'name', 'required placeholder="plan_500_250"', 'full')}
    ${field('Bajada Mbps *', 'down_mbps', 'required type="number" min="1"')}${field('Subida Mbps *', 'up_mbps', 'required type="number" min="1"')}
  </div>${buttons('Crear')}</form>`);
}

export async function formOnt() {
  const { olts } = await api('/olts');
  chassisByOlt = new Map(olts.map((o) => [o.name, o]));
  openModal('Agregar ONT sin registrar', `<form data-form="ont"><div class="fields">
    ${field('SN *', 'sn', 'required class="mono"', 'full')}
    <label class="f">OLT *<select name="olt" required>${options(olts.map((o) => o.name))}</select></label><label class="f">PON *<select name="pon" required>${ponOptions(olts[0]?.name, false)}</select></label>
  </div>${buttons('Agregar')}</form>`);
}

/** Fija o restaura la senal optica de recepcion de un servicio. */
export function formSenal({ id, name, rx, fixed }) {
  openModal(`Senal optica: ${name}`, `<form data-form="senal" data-id="${esc(id)}"><div class="fields">
    ${field('Recepcion (dBm)', 'rx_power', `type="number" step="0.1" min="-50" max="0" value="${Number(rx).toFixed(1)}"`, 'full')}
    <p class="muted full" style="margin:0">Normal desde -27 dBm; debil entre -27 y -30; muy debil por debajo. ${fixed ? 'Hoy esta fijada a mano.' : 'Hoy usa el valor calculado por SN.'}</p>
  </div><div id="formerr"></div><div class="actions"><button class="btn" type="button" data-act="close">Cancelar</button>
    ${fixed ? '<button class="btn" type="button" data-act="rx-reset">Quitar valor fijo</button>' : ''}<button class="btn pri">Fijar</button></div></form>`);
}

// ONT en linea por OLT del ultimo formulario "ONT sin servicio".
let ontsByOlt = new Map();

const ontOptions = (olt) => {
  const list = ontsByOlt.get(olt) ?? [];
  return list.length
    ? list.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} | ${esc(s.pon)} #${s.ont_id} | ${esc(s.sn)}</option>`).join('')
    : '<option value="">Sin ONT en linea</option>';
};

export const fillOnts = (form) => { form.elements.ont.innerHTML = ontOptions(form.elements.olt.value); };

/** Deja una ONT concreta sin servicio, eligiendo la causa. */
export async function formOntCaida() {
  const [{ olts }, { services }] = await Promise.all([api('/olts'), api('/servicios?estado=active&limit=1000')]);
  ontsByOlt = new Map(olts.map((o) => [o.name, []]));
  for (const s of services) if (s.live.online && !s.outage) ontsByOlt.get(s.olt)?.push(s);
  const causas = Object.entries(ONT_CAUSAS).map(([k, c], i) =>
    `<label class="causa"><input type="radio" name="causa" value="${k}" ${i === 0 ? 'checked' : ''}>${icon(ICONS[c.icon])}<b>${c.label}</b><span>${c.hint}</span></label>`).join('');
  openModal('ONT sin servicio', `<form data-form="ont-caida"><div class="fields">
    <label class="f">OLT<select name="olt">${options(olts.map((o) => o.name))}</select></label>
    <label class="f">ONT<select name="ont" required>${ontOptions(olts[0]?.name)}</select></label>
    <div class="causas full">${causas}</div>
  </div>${buttons('Dejar sin servicio')}</form>`);
}

export async function formFalla() {
  const { olts } = await api('/olts');
  openModal('Nueva regla de fallo', `<form data-form="falla"><div class="fields">
    <label class="f">Accion del ERP<select name="action">${options(FAULT_ACTIONS)}</select></label>
    <label class="f">Solo en la OLT<select name="olt"><option value="">Todas</option>${options(olts.map((o) => o.name))}</select></label>
    <label class="f full">Efecto<select name="kind"><option value="error">Responde un error HTTP</option><option value="delay">Responde bien, pero tarda</option><option value="drop">Corta la conexion sin responder</option></select></label>
    ${field('Codigo HTTP', 'code', 'type="number" min="400" max="599" value="503"')}${field('Demora (ms)', 'delay_ms', 'type="number" min="0" max="180000" placeholder="0"')}
    ${field('Mensaje del error', 'message', 'placeholder="Opcional"', 'full')}
    ${field('Probabilidad %', 'probability', 'type="number" min="1" max="100" value="100"')}${field('Disparar solo N veces', 'remaining', 'type="number" min="1" placeholder="Sin limite"')}
  </div>${buttons('Crear')}</form>`);
}

const clean = (f) => {
  const o = Object.fromEntries([...new FormData(f)].filter(([, v]) => v !== ''));
  for (const cb of f.querySelectorAll('input[type=checkbox]')) o[cb.name] = cb.checked;
  return o;
};

/** Envio de cada formulario; devuelve `true` si se envio (la llave no cierra por aqui). */
export const FORMS = {
  key: async (f, { start }) => {
    app.key = clean(f).key; sessionStorage.setItem('simKey', app.key);
    try { await api('/estado'); closeModal(); hooks.show(); start(); } catch (e) { app.key = ''; sessionStorage.removeItem('simKey'); throw e; }
  },
  servicio: async (f) => { await api('/servicios', { method: 'POST', body: clean(f) }); toast('Servicio creado'); },
  instantanea: async (f) => { await api('/instantaneas', { method: 'POST', body: clean(f) }); toast('Instantanea guardada'); },
  olt: async (f) => { await api('/olts', { method: 'POST', body: clean(f) }); toast('OLT creada'); },
  plan: async (f) => { await api('/planes', { method: 'POST', body: clean(f) }); toast('Plan creado'); },
  ont: async (f) => { await api('/ont', { method: 'POST', body: clean(f) }); toast('ONT agregada'); },
  senal: async (f) => { await api(`/servicio/${encodeURIComponent(f.dataset.id)}`, { method: 'POST', body: { rx_power: Number(clean(f).rx_power) } }); toast('Senal fijada'); },
  'ont-caida': async (f) => {
    const b = clean(f);
    await api('/incidentes/ont-sin-servicio', { method: 'POST', body: { id: b.ont, causa: b.causa } });
    toast('ONT sin servicio');
  },
  falla: async (f) => {
    const b = clean(f);
    const body = { action: b.action, olt: b.olt, kind: b.kind, message: b.message };
    for (const k of ['code', 'delay_ms', 'probability', 'remaining']) if (b[k] !== undefined) body[k] = Number(b[k]);
    await api('/fallas', { method: 'POST', body });
    toast('Regla creada');
  },
};
