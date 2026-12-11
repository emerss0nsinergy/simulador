import { api, esc, icon, ICONS, view } from '../core.js';

export async function renderOlts() {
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
