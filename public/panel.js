'use strict';

// ── Utilidades ────────────────────────────────────────────────────────────
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (path) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICONS = {
  resumen: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
  servicios: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>',
  olts: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 9h6v6H9z"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3"/>',
  planes: '<circle cx="12" cy="12" r="9"/><path d="M12 12l4-4"/>',
  ont: '<path d="M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0"/><path d="M12 19h.01"/>',
  bitacora: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  play: '<path d="M6 4l14 8-14 8z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
};
const TABS = [['resumen', 'Resumen'], ['servicios', 'Servicios'], ['olts', 'OLT'], ['planes', 'Planes'], ['ont', 'ONT libres'], ['bitacora', 'Bitacora']];
const STATE = {
  active: ['green', 'Activo'], suspended: ['amber', 'Suspendido'], error: ['red', 'Error'], adopted: ['blue', 'Adoptado'], deleted: ['', 'Eliminado'],
};
const chip = (state) => { const [c, t] = STATE[state] ?? ['', state]; return `<span class="chip ${c}"><i></i>${esc(t)}</span>`; };

let key = sessionStorage.getItem('simKey') || '';
let timer = null;

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/__sim${path}`, {
      method,
      headers: { 'X-API-Key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    setPill('bad', 'Sin conexion');
    throw new Error('No se pudo conectar con el simulador');
  }
  if (res.status === 401) { askKey(); throw new Error('Llave invalida'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

function setPill(kind, text) { const p = $('#pill'); p.className = `pill ${kind}`; p.textContent = text; }
function toast(text, bad = false) {
  const t = $('#toast'); t.textContent = text; t.className = `toast${bad ? ' bad' : ''}`;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 3200);
}
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();

// ── Ventana modal ─────────────────────────────────────────────────────────
function openModal(title, bodyHtml) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet"><div class="titlebar"><span class="dots"><i class="r" data-act="close"></i><i class="y"></i><i class="g"></i></span><h1>${esc(title)}</h1><span style="width:44px"></span></div>${bodyHtml}</div>`;
  m.classList.remove('hidden');
}
const closeModal = () => $('#modal').classList.add('hidden');

function askKey() {
  openModal('Llave del simulador', `<form data-form="key"><label class="f">X-API-Key<input name="key" type="password" autofocus required></label><div id="formerr"></div><div class="actions"><button class="btn pri">Entrar</button></div></form>`);
}

// ── Vistas ────────────────────────────────────────────────────────────────
const view = (html) => { $('#view').innerHTML = html; };
const kpi = (color, ic, value, label) => `<div class="card kpi"><div class="ico bg-${color}">${icon(ICONS[ic])}</div><div><b>${value}</b><span>${label}</span></div></div>`;

function donut(parts) {
  const total = parts.reduce((s, p) => s + p.n, 0) || 1;
  const C = 2 * Math.PI * 40;
  let offset = 0;
  const arcs = parts.filter((p) => p.n > 0).map((p) => {
    const len = (p.n / total) * C;
    const a = `<circle cx="50" cy="50" r="40" fill="none" stroke="${p.color}" stroke-width="14" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 50 50)"/>`;
    offset += len;
    return a;
  }).join('');
  return `<svg width="120" height="120" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="#eee" stroke-width="14"/>${arcs}<text x="50" y="55" text-anchor="middle" font-size="16" font-weight="600" fill="#1d1d1f">${parts.reduce((s, p) => s + p.n, 0)}</text></svg>`;
}

async function renderResumen() {
  const [est, olts] = await Promise.all([api('/estado'), api('/olts')]);
  setPill(est.config.pausado ? 'warn' : 'ok', est.config.pausado ? 'Pausado' : 'En linea');
  const by = (st) => est.servicios.filter((r) => r.state === st).reduce((s, r) => s + r.n, 0);
  const total = est.servicios.reduce((s, r) => s + r.n, 0);
  const act = by('active'), sus = by('suspended'), err = by('error'), other = total - act - sus - err;
  const downOlts = est.olts.filter((o) => !o.up).length;
  const perOlt = olts.olts.map((o) => {
    const rows = est.servicios.filter((r) => r.olt === o.name);
    const n = (st) => rows.filter((r) => r.state === st).reduce((s, r) => s + r.n, 0);
    return { name: o.name, up: o.up, a: n('active'), s: n('suspended'), o: rows.reduce((s, r) => s + r.n, 0) - n('active') - n('suspended') };
  });
  const maxN = Math.max(1, ...perOlt.map((o) => o.a + o.s + o.o));
  const run = est.escenario;
  view(`
    <div class="grid g4">
      ${kpi('blue', 'servicios', total, 'Servicios')}
      ${kpi('green', 'check', act, 'Activos')}
      ${kpi('amber', 'pause', sus, 'Suspendidos')}
      ${kpi(err + other ? 'red' : 'grey', 'alert', err + other, 'Error u otro')}
      ${kpi(downOlts ? 'red' : 'grey', 'olts', `${est.olts.length - downOlts}/${est.olts.length}`, 'OLT arriba')}
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Estados</h3><div class="donut">${donut([
        { n: act, color: '#30b455' }, { n: sus, color: '#f0a000' }, { n: err, color: '#ff3b30' }, { n: other, color: '#0a84ff' }])}
        <div class="legend"><div><i style="background:#30b455"></i>Activos ${act}</div><div><i style="background:#f0a000"></i>Suspendidos ${sus}</div><div><i style="background:#ff3b30"></i>Error ${err}</div><div><i style="background:#0a84ff"></i>Otros ${other}</div></div></div></div>
      <div class="card"><h3>Por OLT</h3><div class="bars">${perOlt.map((o) => `
        <div class="bar-row"><span class="${o.up ? '' : 'muted'}">${esc(o.name)}${o.up ? '' : ' (caida)'}</span>
        <div class="bar"><i style="width:${(o.a / maxN) * 100}%;background:#30b455"></i><i style="width:${(o.s / maxN) * 100}%;background:#f0a000"></i><i style="width:${(o.o / maxN) * 100}%;background:#ff3b30"></i></div>
        <b>${o.a + o.s + o.o}</b></div>`).join('') || '<div class="empty">Sin OLT</div>'}</div></div>
      <div class="card"><h3>Reloj virtual</h3>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">${icon(ICONS.clock)}<b class="mono">${esc(est.reloj.ahora)}</b>${est.reloj.frozenAt ? '<span class="chip blue"><i></i>Congelado</span>' : ''}</div>
        <div class="chips">${['1h', '1d', '7d', '30d'].map((d) => `<button class="btn sm" data-act="clock" data-v="${d}">+${d}</button>`).join('')}
        <button class="btn sm" data-act="clock-toggle" data-v="${est.reloj.frozenAt ? 'reanudar' : 'congelar'}">${est.reloj.frozenAt ? 'Reanudar' : 'Congelar'}</button></div></div>
      <div class="card"><h3>Comportamiento</h3><div style="display:grid;gap:12px">
        <label class="switch"><input type="checkbox" data-act="cfg" data-k="pausado" ${est.config.pausado ? 'checked' : ''}>Pausado (corta las conexiones del ERP)</label>
        <label class="switch"><input type="checkbox" data-act="cfg" data-k="estricto_autofind" ${est.config.estricto_autofind ? 'checked' : ''}>Alta exige ONT en la lista libre</label>
        <div style="display:flex;gap:8px;align-items:center"><span class="muted">Latencia OLT</span><input id="lat" type="number" min="0" max="180000" step="100" value="${est.config.latencia_olt_ms}" style="width:110px"><span class="muted">ms</span><button class="btn sm" data-act="lat">Guardar</button></div>
      </div></div>
    </div>
    ${run ? `<p class="muted" style="margin-top:14px">Escenario: ${esc(run.perfil ?? run.origen)} | semilla ${esc(run.semilla)} | ${esc(new Date(run.at).toLocaleString())}</p>` : ''}`);
}

const S = { q: '', olt: '', estado: '', offset: 0, limit: 25 };

async function renderServicios() {
  const [res, olts] = await Promise.all([api(`/servicios?${qs({ q: S.q, olt: S.olt, estado: S.estado, offset: S.offset, limit: S.limit })}`), api('/olts')]);
  const from = res.total ? S.offset + 1 : 0, to = S.offset + res.count;
  const rows = res.services.map((s) => `<tr>
    <td>${chip(s.state)}${s.state === 'active' && !s.live.online ? ' <span class="chip"><i></i>Sin enlace</span>' : ''}</td>
    <td><b>${esc(s.name)}</b><div class="muted">${esc(s.contract ?? '')}</div></td>
    <td class="mono">${esc(s.sn)}</td>
    <td class="mono nowrap">${esc(s.olt)} | ${esc(s.pon)} | #${esc(s.ont_id)}</td>
    <td class="mono">${esc(s.ipv4.address)}</td>
    <td><span class="chip blue">${esc(s.plan ?? '-')}</span></td>
    <td class="nowrap">
      <button class="btn ic" title="${s.state === 'suspended' ? 'Reanudar' : 'Suspender'}" data-act="svc-state" data-id="${esc(s.id)}" data-v="${s.state === 'suspended' ? 'active' : 'suspended'}">${icon(s.state === 'suspended' ? ICONS.play : ICONS.pause)}</button>
      <button class="btn ic danger" title="Eliminar" data-act="svc-del" data-id="${esc(s.id)}">${icon(ICONS.trash)}</button></td></tr>`).join('');
  view(`
    <div class="toolbar">
      <input id="q" placeholder="Buscar SN, IP, contrato, nombre" value="${esc(S.q)}" style="min-width:260px">
      <select id="fo"><option value="">Todas las OLT</option>${olts.olts.map((o) => `<option ${S.olt === o.name ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>
      <select id="fe"><option value="">Todos los estados</option>${Object.keys(STATE).filter((k) => k !== 'deleted').map((k) => `<option value="${k}" ${S.estado === k ? 'selected' : ''}>${STATE[k][1]}</option>`).join('')}</select>
      <span class="sp"></span>
      <button class="btn pri" data-act="svc-new">${icon(ICONS.plus)}Nuevo servicio</button>
    </div>
    ${res.count ? `<table><thead><tr><th>Estado</th><th>Servicio</th><th>SN</th><th>Ubicacion</th><th>IP</th><th>Plan</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <div class="pager"><span>${from}-${to} de ${res.total}</span><button class="btn sm" data-act="page" data-v="-1" ${S.offset === 0 ? 'disabled' : ''}>Anterior</button><button class="btn sm" data-act="page" data-v="1" ${to >= res.total ? 'disabled' : ''}>Siguiente</button></div>`
      : '<div class="empty">Sin servicios</div>'}`);
}

async function renderOlts() {
  const { olts } = await api('/olts');
  view(`<div class="toolbar"><span class="sp"></span><button class="btn pri" data-act="olt-new">${icon(ICONS.plus)}Nueva OLT</button></div>
    <div class="grid g2">${olts.map((o) => `<div class="card olt-card">
      <div class="head">${icon(ICONS.olts)}<b>${esc(o.name)}</b>
        <button class="btn ic danger" title="Eliminar" data-act="olt-del" data-id="${esc(o.name)}">${icon(ICONS.trash)}</button></div>
      <div class="muted">${esc([o.vendor, o.product].filter(Boolean).join(' '))} | ${esc(o.host ?? 'sin host')} | S-VLAN ${esc(o.svlan ?? '-')}</div>
      <div class="chips"><span class="chip blue"><i></i>${o.servicios} servicios</span><span class="chip"><i></i>${o.pons} PON</span>
        ${o.readonly ? '<span class="chip amber"><i></i>Solo lectura</span>' : ''}${o.operator ? '<span class="chip amber"><i></i>Otro operador</span>' : ''}${o.up ? '' : '<span class="chip red"><i></i>Sin respuesta</span>'}</div>
      <div style="display:flex;gap:18px;flex-wrap:wrap">
        <label class="switch"><input type="checkbox" data-act="olt-flag" data-id="${esc(o.name)}" data-k="up" ${o.up ? 'checked' : ''}>Responde</label>
        <label class="switch"><input type="checkbox" data-act="olt-flag" data-id="${esc(o.name)}" data-k="readonly" ${o.readonly ? 'checked' : ''}>Solo lectura</label></div>
    </div>`).join('')}</div>`);
}

async function renderPlanes() {
  const { planes } = await api('/planes');
  view(`<div class="toolbar"><span class="sp"></span><button class="btn pri" data-act="plan-new">${icon(ICONS.plus)}Nuevo plan</button></div>
    <table><thead><tr><th>Plan</th><th>Bajada</th><th>Subida</th><th>En uso</th><th></th></tr></thead><tbody>${planes.map((p) => `<tr>
      <td><b class="mono">${esc(p.name)}</b></td><td>${p.down_mbps} Mbps</td><td>${p.up_mbps} Mbps</td><td>${p.usados}</td>
      <td><button class="btn ic danger" title="Eliminar" data-act="plan-del" data-id="${esc(p.name)}">${icon(ICONS.trash)}</button></td></tr>`).join('')}</tbody></table>`);
}

async function renderOnt() {
  const { onts } = await api('/ont');
  view(`<div class="toolbar"><span class="sp"></span><button class="btn pri" data-act="ont-new">${icon(ICONS.plus)}Agregar ONT</button></div>
    ${onts.length ? `<table><thead><tr><th>SN</th><th>OLT</th><th>PON</th><th>Equipo</th><th>Visto</th><th></th></tr></thead><tbody>${onts.map((o) => `<tr>
      <td class="mono">${esc(o.sn)}</td><td>${esc(o.olt)}</td><td class="mono">${esc(o.pon)}</td><td>${esc(o.vendor)} ${esc(o.model)}</td><td class="muted">${esc(o.seen_at)}</td>
      <td><button class="btn ic danger" title="Quitar" data-act="ont-del" data-id="${esc(o.olt)}|${esc(o.sn)}">${icon(ICONS.trash)}</button></td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">No hay ONT sin registrar</div>'}`);
}

async function renderBitacora() {
  const { peticiones } = await api('/bitacora?limit=60');
  const cls = (s) => (s >= 500 ? 'red' : s >= 400 ? 'amber' : 'green');
  view(`<div class="toolbar"><span class="muted">Lo que el ERP pide al simulador (se actualiza solo)</span></div>
    ${peticiones.length ? `<table><thead><tr><th>Hora</th><th>Estado</th><th>Accion</th><th>Parametros</th><th>ms</th></tr></thead><tbody>${peticiones.map((p) => `<tr>
      <td class="muted nowrap">${esc(new Date(p.at).toLocaleTimeString())}</td><td><span class="chip ${cls(p.status)}"><i></i>${p.status}</span></td>
      <td class="mono">${esc(p.action ?? p.path)}</td>
      <td class="mono muted" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(Object.entries(p.params ?? {}).filter(([k]) => k !== 'action').map(([k, v]) => `${k}=${v}`).join(' '))}</td>
      <td class="muted">${p.ms}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Sin peticiones todavia</div>'}`);
}

const VIEWS = { resumen: renderResumen, servicios: renderServicios, olts: renderOlts, planes: renderPlanes, ont: renderOnt, bitacora: renderBitacora };
let tab = (location.hash || '#resumen').slice(1);
if (!VIEWS[tab]) tab = 'resumen';

async function show(name = tab) {
  tab = name;
  location.hash = name;
  $('#tabs').innerHTML = TABS.map(([id, label]) => `<button class="tab ${id === tab ? 'on' : ''}" data-act="tab" data-id="${id}">${icon(ICONS[id])}${label}</button>`).join('');
  clearInterval(timer);
  if (!key) return askKey();
  $('#view').innerHTML = '<div class="loading"><span class="spin"></span></div>';
  try {
    await VIEWS[tab]();
    if (tab === 'bitacora') timer = setInterval(() => VIEWS[tab]().catch(() => {}), 3000);
  } catch (e) {
    view(`<div class="empty">${esc(e.message)}</div>`);
  }
}

// ── Formularios ───────────────────────────────────────────────────────────
const field = (label, name, extra = '', cls = '') => `<label class="f ${cls}">${label}<input name="${name}" ${extra}></label>`;
const options = (items, sel) => items.map((v) => `<option ${v === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');

async function formServicio() {
  const [{ olts }, { planes }] = await Promise.all([api('/olts'), api('/planes')]);
  openModal('Nuevo servicio', `<form data-form="servicio"><div class="fields">
    ${field('SN de la ONT *', 'sn', 'required placeholder="HWTC1A2B3C4D o 16 hex" class="mono"', 'full')}
    <label class="f">OLT *<select name="olt" required>${options(olts.map((o) => o.name))}</select></label>
    <label class="f">Plan *<select name="plan" required>${options(planes.map((p) => p.name))}</select></label>
    ${field('IP (opcional)', 'ip', 'placeholder="100.64.0.10"')}
    ${field('PON (opcional)', 'pon', 'placeholder="0/1/3"')}
    ${field('Nombre', 'name')}${field('Contrato', 'contract')}
    ${field('ONT id (opcional)', 'ont_id', 'type="number" min="0" max="127"')}
    <label class="f">Estado<select name="state"><option value="active">Activo</option><option value="suspended">Suspendido</option><option value="error">Error</option><option value="adopted">Adoptado</option></select></label>
    <label class="switch full"><input type="checkbox" name="online" checked>En linea</label>
  </div><div id="formerr"></div><div class="actions"><button class="btn" type="button" data-act="close">Cancelar</button><button class="btn pri">Crear</button></div></form>`);
}

function formOlt() {
  openModal('Nueva OLT', `<form data-form="olt"><div class="fields">
    ${field('Nombre *', 'name', 'required placeholder="OLT-PRUEBA-01"', 'full')}
    ${field('Fabricante', 'vendor', 'placeholder="huawei"')}${field('Modelo', 'product', 'placeholder="MA5800"')}
    ${field('Host', 'host', 'placeholder="10.255.0.50"')}${field('S-VLAN', 'svlan', 'type="number" min="1" max="4094"')}
    <label class="switch"><input type="checkbox" name="readonly">Solo lectura</label>
  </div><div id="formerr"></div><div class="actions"><button class="btn" type="button" data-act="close">Cancelar</button><button class="btn pri">Crear</button></div></form>`);
}

function formPlan() {
  openModal('Nuevo plan', `<form data-form="plan"><div class="fields">
    ${field('Nombre *', 'name', 'required placeholder="plan_500_250"', 'full')}
    ${field('Bajada Mbps *', 'down_mbps', 'required type="number" min="1"')}${field('Subida Mbps *', 'up_mbps', 'required type="number" min="1"')}
  </div><div id="formerr"></div><div class="actions"><button class="btn" type="button" data-act="close">Cancelar</button><button class="btn pri">Crear</button></div></form>`);
}

async function formOnt() {
  const { olts } = await api('/olts');
  openModal('Agregar ONT sin registrar', `<form data-form="ont"><div class="fields">
    ${field('SN *', 'sn', 'required class="mono"', 'full')}
    <label class="f">OLT *<select name="olt" required>${options(olts.map((o) => o.name))}</select></label>${field('PON *', 'pon', 'required placeholder="0/1/3"')}
  </div><div id="formerr"></div><div class="actions"><button class="btn" type="button" data-act="close">Cancelar</button><button class="btn pri">Agregar</button></div></form>`);
}

const clean = (f) => {
  const o = Object.fromEntries([...new FormData(f)].filter(([, v]) => v !== ''));
  for (const cb of f.querySelectorAll('input[type=checkbox]')) o[cb.name] = cb.checked;
  return o;
};

const FORMS = {
  key: async (f) => {
    key = clean(f).key; sessionStorage.setItem('simKey', key);
    try { await api('/estado'); closeModal(); show(); } catch (e) { key = ''; sessionStorage.removeItem('simKey'); $('#formerr').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  },
  servicio: async (f) => { await api('/servicios', { method: 'POST', body: clean(f) }); toast('Servicio creado'); },
  olt: async (f) => { await api('/olts', { method: 'POST', body: clean(f) }); toast('OLT creada'); },
  plan: async (f) => { await api('/planes', { method: 'POST', body: clean(f) }); toast('Plan creado'); },
  ont: async (f) => { await api('/ont', { method: 'POST', body: clean(f) }); toast('ONT agregada'); },
};

document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  try {
    await FORMS[f.dataset.form](f);
    if (f.dataset.form !== 'key') { closeModal(); show(); }
  } catch (err) {
    const box = $('#formerr'); if (box) box.innerHTML = `<div class="err">${esc(err.message)}</div>`;
  }
});

// ── Acciones ──────────────────────────────────────────────────────────────
const run = async (fn, okText) => { try { await fn(); if (okText) toast(okText); show(); } catch (e) { toast(e.message, true); } };

const ACT = {
  close: closeModal,
  tab: (el) => show(el.dataset.id),
  page: (el) => { S.offset = Math.max(0, S.offset + Number(el.dataset.v) * S.limit); show(); },
  'svc-new': () => formServicio().catch((e) => toast(e.message, true)),
  'svc-state': (el) => run(() => api(`/servicio/${encodeURIComponent(el.dataset.id)}`, { method: 'POST', body: { state: el.dataset.v } })),
  'svc-del': (el) => confirm('Eliminar este servicio?') && run(() => api(`/servicios/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' }), 'Servicio eliminado'),
  'olt-new': formOlt,
  'olt-del': (el) => confirm(`Eliminar la OLT ${el.dataset.id}?`) && run(() => api(`/olts/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' }), 'OLT eliminada'),
  'plan-new': formPlan,
  'plan-del': (el) => confirm(`Eliminar el plan ${el.dataset.id}?`) && run(() => api(`/planes/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' }), 'Plan eliminado'),
  'ont-new': () => formOnt().catch((e) => toast(e.message, true)),
  'ont-del': (el) => { const [olt, sn] = el.dataset.id.split('|'); run(() => api(`/ont/${encodeURIComponent(olt)}/${encodeURIComponent(sn)}`, { method: 'DELETE' })); },
  clock: (el) => run(() => api('/reloj', { method: 'POST', body: { accion: 'avanzar', duracion: el.dataset.v } }), `Reloj +${el.dataset.v}`),
  'clock-toggle': (el) => run(() => api('/reloj', { method: 'POST', body: { accion: el.dataset.v } })),
  lat: () => run(() => api('/config', { method: 'POST', body: { latencia_olt_ms: Number($('#lat').value) } }), 'Latencia guardada'),
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.matches('input[type=checkbox]')) return;
  ACT[el.dataset.act]?.(el);
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.id === 'fo') { S.olt = el.value; S.offset = 0; show(); }
  else if (el.id === 'fe') { S.estado = el.value; S.offset = 0; show(); }
  else if (el.dataset.act === 'cfg') {
    const body = el.dataset.k === 'pausado' ? null : { [el.dataset.k]: el.checked };
    run(() => (body ? api('/config', { method: 'POST', body }) : api(el.checked ? '/pausa' : '/reanudar', { method: 'POST' })));
  } else if (el.dataset.act === 'olt-flag') {
    run(() => api(`/olts/${encodeURIComponent(el.dataset.id)}`, { method: 'PATCH', body: { [el.dataset.k]: el.checked } }));
  }
});

let searchTimer;
document.addEventListener('input', (e) => {
  if (e.target.id !== 'q') return;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { S.q = e.target.value.trim(); S.offset = 0; show().then(() => { const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }); }, 350);
});

show();
