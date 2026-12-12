import { api, chip, esc, icon, ICONS, ONT_CAUSAS, qs, STATE, view } from '../core.js';

/** Filtros y pagina de la tabla; se conservan al cambiar de pestana. */
export const S = { q: '', olt: '', estado: '', offset: 0, limit: 25 };

const OUTAGE = {
  pon: 'PON caido', olt: 'OLT caida', ont: 'Sin enlace (incidente)',
  ...Object.fromEntries(Object.entries(ONT_CAUSAS).map(([k, c]) => [`ont-${k}`, c.label])),
};

/** Recepcion en dBm con el color de su clase: normal >= -27, debil >= -30, muy debil por debajo. */
const rxCell = (s) => {
  const cls = s.rx_dbm >= -27 ? 'green' : s.rx_dbm >= -30 ? 'amber' : 'red';
  return `<span class="chip ${cls}"><i></i>${s.rx_dbm.toFixed(1)} dBm</span>${s.rx_fijado ? ' <span class="muted" title="Fijada a mano">fija</span>' : ''}`;
};

const linkCell = (s) => {
  if (s.state !== 'active') return '';
  if (s.reiniciando) return ' <span class="chip blue"><i></i>Reiniciando</span>';
  if (s.live.online) return '';
  return ` <span class="chip red"><i></i>${esc(OUTAGE[s.outage] ?? 'Sin enlace')}</span>`;
};

export async function renderServicios() {
  const [res, olts] = await Promise.all([api(`/servicios?${qs({ q: S.q, olt: S.olt, estado: S.estado, offset: S.offset, limit: S.limit })}`), api('/olts')]);
  const from = res.total ? S.offset + 1 : 0, to = S.offset + res.count;
  const rows = res.services.map((s) => `<tr>
    <td>${chip(s.state)}${linkCell(s)}</td>
    <td><b>${esc(s.name)}</b><div class="muted">${esc(s.contract ?? '')}</div></td>
    <td class="mono">${esc(s.sn)}</td>
    <td class="mono nowrap">${esc(s.olt)} | ${esc(s.pon)} | #${esc(s.ont_id)}</td>
    <td class="mono">${esc(s.ipv4.address)}</td>
    <td><span class="chip blue">${esc(s.plan ?? '-')}</span></td>
    <td class="nowrap">${rxCell(s)}</td>
    <td class="nowrap">
      <button class="btn ic" title="Senal optica" data-act="svc-rx" data-id="${esc(s.id)}" data-name="${esc(s.name)}" data-rx="${s.rx_dbm}" data-fix="${s.rx_fijado}">${icon(ICONS.senal)}</button>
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
    ${res.count ? `<table><thead><tr><th>Estado</th><th>Servicio</th><th>SN</th><th>Ubicacion</th><th>IP</th><th>Plan</th><th>Rx</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <div class="pager"><span>${from}-${to} de ${res.total}</span><button class="btn sm" data-act="page" data-v="-1" ${S.offset === 0 ? 'disabled' : ''}>Anterior</button><button class="btn sm" data-act="page" data-v="1" ${to >= res.total ? 'disabled' : ''}>Siguiente</button></div>`
      : '<div class="empty">Sin servicios</div>'}`);
}
