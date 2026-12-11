import { api, esc, icon, ICONS, view } from '../core.js';

export async function renderPlanes() {
  const { planes } = await api('/planes');
  view(`<div class="toolbar"><span class="sp"></span><button class="btn pri" data-act="plan-new">${icon(ICONS.plus)}Nuevo plan</button></div>
    <table><thead><tr><th>Plan</th><th>Bajada</th><th>Subida</th><th>En uso</th><th></th></tr></thead><tbody>${planes.map((p) => `<tr>
      <td><b class="mono">${esc(p.name)}</b></td><td>${p.down_mbps} Mbps</td><td>${p.up_mbps} Mbps</td><td>${p.usados}</td>
      <td><button class="btn ic danger" title="Eliminar" data-act="plan-del" data-id="${esc(p.name)}">${icon(ICONS.trash)}</button></td></tr>`).join('')}</tbody></table>`);
}

export async function renderOnt() {
  const { onts } = await api('/ont');
  view(`<div class="toolbar"><span class="sp"></span><button class="btn pri" data-act="ont-new">${icon(ICONS.plus)}Agregar ONT</button></div>
    ${onts.length ? `<table><thead><tr><th>SN</th><th>OLT</th><th>PON</th><th>Equipo</th><th>Visto</th><th></th></tr></thead><tbody>${onts.map((o) => `<tr>
      <td class="mono">${esc(o.sn)}</td><td>${esc(o.olt)}</td><td class="mono">${esc(o.pon)}</td><td>${esc(o.vendor)} ${esc(o.model)}</td><td class="muted">${esc(o.seen_at)}</td>
      <td><button class="btn ic danger" title="Quitar" data-act="ont-del" data-id="${esc(o.olt)}|${esc(o.sn)}">${icon(ICONS.trash)}</button></td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">No hay ONT sin registrar</div>'}`);
}
