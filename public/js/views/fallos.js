import { api, esc, icon, ICONS, ONT_CAUSAS, view } from '../core.js';

// Fallos del BNG (que responde el simulador al ERP) e incidentes de red (caidas de PON, OLT y ONT).

/** Valores de la tarjeta de incidentes; sobreviven al repintado automatico. */
export const E = { olt: '', pon: '', n: 10 };

export const FAULT_ACTIONS = [
  '*', 'service-add', 'service-set', 'service-del', 'service-suspend', 'service-resume', 'service-list', 'service-get', 'service-unregistered',
  'plan-list', 'plan-add', 'plan-del', 'networks', 'ip-info', 'iface-list', 'active', 'alerts', 'doctor',
  'olt-ont-optical', 'olt-ont-reboot', 'health', 'olts', 'graph', 'service-graph', 'status',
];

const effect = (f) => {
  const wait = f.delay_ms > 0 ? `${f.delay_ms} ms` : '';
  if (f.kind === 'drop') return `Corta la conexion${wait ? ` tras ${wait}` : ''}`;
  if (f.kind === 'delay') return `Demora ${wait}`;
  return `Error ${f.code ?? 502}${wait ? ` tras ${wait}` : ''}${f.message ? ` | ${f.message}` : ''}`;
};

const INCIDENT = { pon: 'PON caido', olt: 'OLT sin energia', ont: 'ONT sin enlace' };

export async function renderFallos() {
  const [{ fallas }, inc, { olts }] = await Promise.all([api('/fallas'), api('/incidentes'), api('/olts')]);
  const rules = fallas.map((f) => `<tr class="${f.enabled ? '' : 'off'}">
    <td class="mono">${esc(f.action)}</td>
    <td>${f.olt ? esc(f.olt) : '<span class="muted">todas</span>'}</td>
    <td>${esc(effect(f))}</td>
    <td>${f.probability}%</td>
    <td>${f.remaining == null ? '<span class="muted">sin limite</span>' : f.remaining}</td>
    <td>${f.hits}</td>
    <td><label class="switch"><input type="checkbox" data-act="fault-toggle" data-id="${f.id}" ${f.enabled ? 'checked' : ''}></label></td>
    <td><button class="btn ic danger" title="Eliminar" data-act="fault-del" data-id="${f.id}">${icon(ICONS.trash)}</button></td></tr>`).join('');
  const chips = [
    ...inc.caidas.map((c) => `<span class="chip red"><i></i>${INCIDENT[c.outage] ?? c.outage}: ${esc(c.olt)}${c.outage === 'pon' ? ` ${esc(c.pon)}` : ''} (${c.n})</span>`),
    ...inc.olts_sin_respuesta.map((o) => `<span class="chip red"><i></i>${esc(o)} sin respuesta</span>`),
  ];
  const ontRows = inc.onts.map((o) => `<tr>
    <td><span class="chip red"><i></i>${esc(ONT_CAUSAS[o.outage.slice(4)]?.label ?? o.outage)}</span></td>
    <td><b>${esc(o.name)}</b></td>
    <td class="mono nowrap">${esc(o.olt)} | ${esc(o.pon)} | #${o.ont_id}</td>
    <td class="mono">${esc(o.sn)}</td>
    <td><button class="btn ic" title="Restaurar" data-act="ont-restore" data-id="${esc(o.id)}">${icon(ICONS.check)}</button></td></tr>`).join('');
  view(`<div class="grid g2">
    <div class="card"><h3>Incidentes de red</h3>
      <p class="muted" style="margin:0 0 10px">Dejan ONT sin enlace; el ERP lo ve en salud, alertas y el estado de cada servicio.</p>
      <div style="display:grid;gap:10px">
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <select id="ev-olt"><option value="">Cualquier OLT</option>${olts.map((o) => `<option ${E.olt === o.name ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>
          <input id="ev-pon" placeholder="PON (0/1/3)" value="${esc(E.pon)}" style="width:120px">
          <input id="ev-n" type="number" min="1" max="5000" value="${E.n}" style="width:80px" title="Cantidad de ONT al azar">
        </div>
        <div class="chips">
          <button class="btn sm" data-act="ev" data-v="pon-caido">Apagar PON</button>
          <button class="btn sm" data-act="ev" data-v="olt-caida">Cortar energia de la OLT</button>
          <button class="btn sm" data-act="ev" data-v="onts-sin-enlace">ONT sin enlace al azar</button>
          <button class="btn sm" data-act="ont-caida-new">${icon(ICONS.ont)}ONT sin servicio</button>
          <button class="btn sm pri" data-act="ev" data-v="restaurar">Restaurar</button>
        </div>
        <div class="chips">${chips.join('') || (ontRows ? '' : '<span class="muted">Sin incidentes activos</span>')}</div>
        ${ontRows ? `<table><thead><tr><th>Causa</th><th>ONT</th><th>Ubicacion</th><th>SN</th><th></th></tr></thead><tbody>${ontRows}</tbody></table>` : ''}
      </div></div>
    <div class="card"><h3>Que significa cada uno</h3>
      <div class="muted" style="display:grid;gap:6px">
        <div><b>Apagar PON</b>: todas las ONT del puerto quedan sin enlace (corte de fibra). Pide OLT y PON.</div>
        <div><b>Cortar energia</b>: la OLT deja de responder y todas sus ONT caen. Pide OLT.</div>
        <div><b>ONT al azar</b>: la cantidad indicada pierde el enlace; la OLT es opcional.</div>
        <div><b>ONT sin servicio</b>: una ONT elegida deja de recibir trafico y de responder (sin energia, desconfigurada o danada). Se restaura desde su fila.</div>
        <div><b>Restaurar</b>: devuelve lo caido; con OLT y PON solo ese puerto, con OLT solo esa OLT, sin nada todo.</div>
      </div></div>
  </div>
  <div class="card" style="margin-top:14px"><h3>Fallos del BNG</h3>
    <div class="toolbar"><span class="muted">Que responde el simulador cuando el ERP pide una accion</span><span class="sp"></span>
      <button class="btn pri" data-act="fault-new">${icon(ICONS.plus)}Nueva regla</button></div>
    ${fallas.length ? `<table><thead><tr><th>Accion</th><th>OLT</th><th>Efecto</th><th>Prob.</th><th>Quedan</th><th>Disparos</th><th>Activa</th><th></th></tr></thead><tbody>${rules}</tbody></table>`
      : '<div class="empty">Sin reglas: el simulador responde siempre bien</div>'}
  </div>`);
}
