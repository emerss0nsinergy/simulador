// Nucleo del panel: utilidades, estado compartido, llamadas a /__sim, ventana modal y piezas visuales.

export const $ = (sel, el = document) => el.querySelector(sel);
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();

export const icon = (path) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
export const ICONS = {
  resumen: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
  servicios: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>',
  olts: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 9h6v6H9z"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3"/>',
  redes: '<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5v4M12 11.5l-5.5 5.5M12 11.5l5.5 5.5"/>',
  interfaces: '<rect x="3" y="14" width="18" height="6" rx="1"/><path d="M7 14v-3M12 14V8M17 14v-3M7 17h.01M12 17h.01M17 17h.01"/>',
  fallos: '<path d="M13 2L3 14h7l-1 8 10-12h-7z"/>',
  planes: '<circle cx="12" cy="12" r="9"/><path d="M12 12l4-4"/>',
  ont: '<path d="M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0"/><path d="M12 19h.01"/>',
  bitacora: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  senal: '<path d="M2 20h.01M7 20v-4M12 20v-8M17 20V8M22 20V4"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  play: '<path d="M6 4l14 8-14 8z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
  config: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
};

/** Causas con las que se deja una ONT sin servicio; la clave es la que recibe `/incidentes/ont-sin-servicio`. */
export const ONT_CAUSAS = {
  energia: { label: 'Sin energia', icon: 'power', hint: 'Apagada o sin luz' },
  configuracion: { label: 'Desconfigurada', icon: 'config', hint: 'Perdio su configuracion' },
  danada: { label: 'Danada', icon: 'alert', hint: 'Equipo o fibra danados' },
};

export const TABS = [
  ['resumen', 'Resumen'], ['servicios', 'Servicios'], ['olts', 'OLT'], ['redes', 'Pools IP'], ['interfaces', 'Interfaces'],
  ['fallos', 'Fallos'], ['planes', 'Planes'], ['ont', 'ONT libres'], ['bitacora', 'Bitacora'],
];

/** Estado compartido por todo el panel. */
export const app = {
  key: sessionStorage.getItem('simKey') || '',
  tab: 'resumen',
  live: false, // flujo SSE conectado
  paused: false,
  pending: false, // hay un cambio por mostrar que se aplazo (ventana abierta o escribiendo)
};

/** Funciones que registra main.js para no crear dependencias circulares entre modulos. */
export const hooks = { show: async () => {}, refresh: () => {} };

export const STATE = {
  active: ['green', 'Activo'], suspended: ['amber', 'Suspendido'], error: ['red', 'Error'], adopted: ['blue', 'Adoptado'], deleted: ['', 'Eliminado'],
};
export const chip = (state) => { const [c, t] = STATE[state] ?? ['', state]; return `<span class="chip ${c}"><i></i>${esc(t)}</span>`; };

// ── Estado visual y avisos ────────────────────────────────────────────────
export function setPill(kind, text) { const p = $('#pill'); p.className = `pill ${kind}`; p.textContent = text; }
export function paintPill() {
  if (!app.live) setPill('bad', 'Sin conexion');
  else if (app.paused) setPill('warn', 'Pausado');
  else setPill('ok', 'En vivo');
}
export function toast(text, bad = false) {
  const t = $('#toast'); t.textContent = text; t.className = `toast${bad ? ' bad' : ''}`;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 3200);
}

// ── Llamadas a /__sim ─────────────────────────────────────────────────────
export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/__sim${path}`, {
      method,
      headers: { 'X-API-Key': app.key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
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

/** Ejecuta una accion, avisa el resultado y vuelve a pintar la pestana. */
export async function run(fn, okText) {
  try { await fn(); if (okText) toast(okText); hooks.show(); } catch (e) { toast(e.message, true); }
}

// ── Ventana modal ─────────────────────────────────────────────────────────
export function openModal(title, bodyHtml) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet"><div class="titlebar"><span class="dots"><i class="r" data-act="close"></i><i class="y"></i><i class="g"></i></span><h1>${esc(title)}</h1><span style="width:44px"></span></div>${bodyHtml}</div>`;
  m.classList.remove('hidden');
}
export const closeModal = () => { $('#modal').classList.add('hidden'); if (app.pending) hooks.refresh(); };

export function askKey() {
  openModal('Llave del simulador', `<form data-form="key"><label class="f">X-API-Key<input name="key" type="password" autofocus required></label><div id="formerr"></div><div class="actions"><button class="btn pri">Entrar</button></div></form>`);
}

// ── Piezas visuales ───────────────────────────────────────────────────────
export const view = (html) => { $('#view').innerHTML = html; };
export const kpi = (color, ic, value, label) => `<div class="card kpi"><div class="ico bg-${color}">${icon(ICONS[ic])}</div><div><b>${value}</b><span>${label}</span></div></div>`;

export function donut(parts) {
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
