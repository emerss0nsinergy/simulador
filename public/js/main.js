import { $, api, app, askKey, closeModal, esc, hooks, icon, ICONS, run, TABS, toast, view } from './core.js';
import { renderResumen } from './views/resumen.js';
import { renderServicios, S } from './views/servicios.js';
import { renderOlts } from './views/olts.js';
import { renderRedes, renderInterfaces, R } from './views/redes.js';
import { renderFallos, E } from './views/fallos.js';
import { renderPlanes, renderOnt } from './views/catalogo.js';
import { renderBitacora } from './views/bitacora.js';
import { FORMS, fillOnts, fillPons, formFalla, formInstantanea, formOlt, formOnt, formOntCaida, formPlan, formSenal, formServicio } from './forms.js';
import { scheduleRefresh, startStream } from './stream.js';

// Punto de entrada: registra las pestanas y reparte los eventos de la pagina.

const VIEWS = {
  resumen: renderResumen, servicios: renderServicios, olts: renderOlts, redes: renderRedes, interfaces: renderInterfaces,
  fallos: renderFallos, planes: renderPlanes, ont: renderOnt, bitacora: renderBitacora,
};
app.tab = (location.hash || '#resumen').slice(1);
if (!VIEWS[app.tab]) app.tab = 'resumen';

async function show(name = app.tab) {
  app.tab = name;
  location.hash = name;
  $('#tabs').innerHTML = TABS.map(([id, label]) => `<button class="tab ${id === app.tab ? 'on' : ''}" data-act="tab" data-id="${id}">${icon(ICONS[id])}${label}</button>`).join('');
  if (!app.key) return askKey();
  app.pending = false;
  $('#view').innerHTML = '<div class="loading"><span class="spin"></span></div>';
  try {
    await VIEWS[app.tab]();
  } catch (e) {
    view(`<div class="empty">${esc(e.message)}</div>`);
  }
}
hooks.show = show;
hooks.render = () => VIEWS[app.tab]();
hooks.refresh = scheduleRefresh;

// ── Formularios ───────────────────────────────────────────────────────────
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  try {
    await FORMS[f.dataset.form](f, { start: startStream });
    if (f.dataset.form !== 'key') { closeModal(); show(); }
  } catch (err) {
    const box = $('#formerr'); if (box) box.innerHTML = `<div class="err">${esc(err.message)}</div>`;
  }
});

// ── Acciones ──────────────────────────────────────────────────────────────
const post = (path, body) => api(path, { method: 'POST', body });
const del = (path) => api(path, { method: 'DELETE' });
const enc = encodeURIComponent;

/** Incidentes de red: cada boton arma su cuerpo con los valores de la tarjeta. */
async function incidente(kind) {
  const need = (cond, text) => { if (!cond) throw new Error(text); };
  try {
    let body = {};
    if (kind === 'pon-caido') { need(E.olt && E.pon, 'Indique la OLT y el PON'); body = { olt: E.olt, pon: E.pon }; }
    else if (kind === 'olt-caida') { need(E.olt, 'Indique la OLT'); body = { olt: E.olt }; }
    else if (kind === 'onts-sin-enlace') body = { count: E.n, olt: E.olt };
    else body = { olt: E.olt, pon: E.pon };
    const r = await post(`/incidentes/${kind}`, body);
    toast(r.afectados !== undefined ? `${r.afectados} servicio(s) sin enlace` : `${r.restaurados} servicio(s) restaurado(s)`);
    show();
  } catch (e) { toast(e.message, true); }
}

const ACT = {
  close: closeModal,
  tab: (el) => show(el.dataset.id),
  page: (el) => { S.offset = Math.max(0, S.offset + Number(el.dataset.v) * S.limit); show(); },
  'svc-new': () => formServicio().catch((e) => toast(e.message, true)),
  'svc-state': (el) => run(() => post(`/servicio/${enc(el.dataset.id)}`, { state: el.dataset.v })),
  'svc-del': (el) => confirm('Eliminar este servicio?') && run(() => del(`/servicios/${enc(el.dataset.id)}`), 'Servicio eliminado'),
  'svc-rx': (el) => formSenal({ id: el.dataset.id, name: el.dataset.name, rx: el.dataset.rx, fixed: el.dataset.fix === 'true' }),
  'rx-reset': () => run(async () => { await post(`/servicio/${enc($('form[data-form=senal]').dataset.id)}`, { rx_power: null }); closeModal(); }, 'Senal restaurada'),
  'pool-fill': (el) => confirm(`Llenar el PON ${el.dataset.pon} de ${el.dataset.olt}?`) && run(() => post('/redes/llenar', { olt: el.dataset.olt, pon: el.dataset.pon }), 'PON lleno'),
  'pool-release': (el) => run(() => post('/redes/liberar-relleno', { olt: el.dataset.olt, pon: el.dataset.pon }), 'Relleno retirado'),
  'pool-block': (el) => run(() => post('/redes/bloquear', { olt: el.dataset.olt, pon: el.dataset.pon, blocked: el.dataset.v === '1' }), el.dataset.v === '1' ? 'PON bloqueado' : 'PON habilitado'),
  'snap-new': formInstantanea,
  'snap-restore': (el) => confirm(`Restaurar la instantanea ${el.dataset.id}? Reemplaza el escenario, el reloj y las banderas actuales.`) && run(() => post(`/instantaneas/${enc(el.dataset.id)}/restaurar`), 'Estado restaurado'),
  'snap-del': (el) => confirm(`Eliminar la instantanea ${el.dataset.id}?`) && run(() => del(`/instantaneas/${enc(el.dataset.id)}`), 'Instantanea eliminada'),
  'olt-new': formOlt,
  'olt-del': (el) => confirm(`Eliminar la OLT ${el.dataset.id}?`) && run(() => del(`/olts/${enc(el.dataset.id)}`), 'OLT eliminada'),
  'plan-new': formPlan,
  'plan-del': (el) => confirm(`Eliminar el plan ${el.dataset.id}?`) && run(() => del(`/planes/${enc(el.dataset.id)}`), 'Plan eliminado'),
  'ont-new': () => formOnt().catch((e) => toast(e.message, true)),
  'ont-del': (el) => { const [olt, sn] = el.dataset.id.split('|'); run(() => del(`/ont/${enc(olt)}/${enc(sn)}`)); },
  'fault-new': () => formFalla().catch((e) => toast(e.message, true)),
  'fault-del': (el) => run(() => del(`/fallas/${el.dataset.id}`), 'Regla eliminada'),
  ev: (el) => incidente(el.dataset.v),
  'ont-caida-new': () => formOntCaida().catch((e) => toast(e.message, true)),
  'ont-restore': (el) => run(() => post('/incidentes/restaurar', { id: el.dataset.id }), 'ONT restaurada'),
  clock: (el) => run(() => post('/reloj', { accion: 'avanzar', duracion: el.dataset.v }), `Reloj +${el.dataset.v}`),
  'clock-toggle': (el) => run(() => post('/reloj', { accion: el.dataset.v })),
  lat: () => run(() => post('/config', { latencia_olt_ms: Number($('#lat').value) }), 'Latencia guardada'),
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.matches('input[type=checkbox]')) return;
  ACT[el.dataset.act]?.(el);
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.id === 'ro') { R.olt = el.value; show(); }
  else if (el.id === 'fo') { S.olt = el.value; S.offset = 0; show(); }
  else if (el.id === 'fe') { S.estado = el.value; S.offset = 0; show(); }
  else if (el.id === 'ev-olt') E.olt = el.value;
  else if (el.name === 'olt' && el.form?.dataset.form === 'ont-caida') fillOnts(el.form);
  else if (el.name === 'olt' && el.form?.elements.pon) fillPons(el.form);
  else if (el.dataset.act === 'cfg') {
    const body = el.dataset.k === 'pausado' ? null : { [el.dataset.k]: el.checked };
    run(() => (body ? post('/config', body) : post(el.checked ? '/pausa' : '/reanudar')));
  } else if (el.dataset.act === 'olt-flag') {
    run(() => api(`/olts/${enc(el.dataset.id)}`, { method: 'PATCH', body: { [el.dataset.k]: el.checked } }));
  } else if (el.dataset.act === 'fault-toggle') {
    run(() => api(`/fallas/${el.dataset.id}`, { method: 'PATCH', body: { enabled: el.checked } }));
  }
});

let searchTimer;
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'ev-pon') E.pon = el.value.trim();
  else if (el.id === 'ev-n') E.n = Number(el.value) || 1;
  else if (el.id === 'q') {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { S.q = el.value.trim(); S.offset = 0; show().then(() => { const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }); }, 350);
  }
});

show();
startStream();
