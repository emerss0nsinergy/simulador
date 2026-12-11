import { $, app, askKey, hooks, paintPill } from './core.js';
import { S } from './views/servicios.js';

// Tiempo real: flujo SSE por fetch (para poder enviar la llave en el header) y repintado de la pestana abierta.

let refreshT = null;

/** Vuelve a leer la pestana abierta, sin pisar lo que se esta escribiendo ni una ventana abierta. */
export function scheduleRefresh() {
  clearTimeout(refreshT);
  refreshT = setTimeout(async () => {
    const a = document.activeElement;
    const inView = a && $('#view').contains(a);
    const search = inView && a.id === 'q'; // el buscador se conserva: se repinta con su texto y cursor
    const typing = inView && !search && a.matches('input:not([type=checkbox]),textarea');
    if (!$('#modal').classList.contains('hidden') || typing) { app.pending = true; return; }
    app.pending = false;
    const caret = search ? a.selectionStart : 0;
    if (search) S.q = a.value.trim();
    try {
      await hooks.render();
      if (search && $('#q')) { $('#q').focus(); $('#q').setSelectionRange(caret, caret); }
    } catch { /* el siguiente aviso reintenta */ }
  }, 250);
}

function onEvent(block) {
  if (/^event: (.+)$/m.exec(block)?.[1] !== 'cambio') return;
  let data = {};
  try { data = JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? '{}'); } catch { /* aviso sin datos */ }
  // Una peticion de lectura del ERP solo cambia la bitacora; lo demas cambia con una escritura.
  if (data.mutante || app.tab === 'bitacora') scheduleRefresh();
}

let streaming = false;
export async function startStream() {
  if (streaming || !app.key) return;
  streaming = true;
  while (app.key) {
    try {
      const res = await fetch('/__sim/stream', { headers: { 'X-API-Key': app.key } });
      if (res.status === 401) { streaming = false; askKey(); return; }
      if (!res.ok || !res.body) throw new Error('flujo no disponible');
      app.live = true; paintPill();
      if (app.pending || app.tab === 'bitacora') scheduleRefresh(); // lo ocurrido mientras estuvo desconectado
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) { onEvent(buf.slice(0, i)); buf = buf.slice(i + 2); }
      }
    } catch { /* se reintenta abajo */ }
    app.live = false; paintPill();
    await new Promise((r) => setTimeout(r, 3000));
  }
  streaming = false;
}

document.addEventListener('focusout', () => { if (app.pending) setTimeout(scheduleRefresh, 150); });
