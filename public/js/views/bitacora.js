import { api, esc, view } from '../core.js';

export async function renderBitacora() {
  const { peticiones } = await api('/bitacora?limit=60');
  const cls = (s) => (s >= 500 ? 'red' : s >= 400 ? 'amber' : 'green');
  view(`<div class="toolbar"><span class="muted">Lo que el ERP pide al simulador (se actualiza solo)</span></div>
    ${peticiones.length ? `<table><thead><tr><th>Hora</th><th>Estado</th><th>Accion</th><th>Parametros</th><th>ms</th></tr></thead><tbody>${peticiones.map((p) => `<tr>
      <td class="muted nowrap">${esc(new Date(p.at).toLocaleTimeString())}</td><td><span class="chip ${cls(p.status)}"><i></i>${p.status}</span></td>
      <td class="mono">${esc(p.action ?? p.path)}</td>
      <td class="mono muted" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(Object.entries(p.params ?? {}).filter(([k]) => k !== 'action').map(([k, v]) => `${k}=${v}`).join(' '))}</td>
      <td class="muted">${p.ms}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Sin peticiones todavia</div>'}`);
}
