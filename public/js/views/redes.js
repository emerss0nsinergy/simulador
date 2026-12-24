import { api, esc, icon, ICONS, kpi, view } from '../core.js';

// Pools IP (un /24 por PON) e interfaces del router.

const SLOTS = { online: ['En linea', '#30b455'], offline: ['Sin enlace', '#f0a000'], suspended: ['Suspendido', '#0a84ff'], other: ['Error/adoptado', '#ff3b30'] };
export const R = { olt: '' };

export async function renderRedes() {
  const { redes } = await api('/redes');
  const olts = [...new Set(redes.map((r) => r.olt))];
  const shown = redes.filter((r) => !R.olt || r.olt === R.olt);
  const capacity = shown.reduce((s, r) => s + r.pool_size, 0);
  const used = shown.reduce((s, r) => s + r.ocupados, 0);
  const count = (st) => shown.reduce((s, r) => s + r.slots.filter((x) => x.state === st).length, 0);
  const card = (r) => {
    const prefix = r.gateway.replace(/\.1$/, '');
    const byId = new Map(r.slots.map((s) => [s.ont_id, s]));
    const n = (st) => r.slots.filter((s) => s.state === st).length;
    const cells = Array.from({ length: r.pool_size }, (_, i) => {
      const s = byId.get(i);
      const ip = `${prefix}.${2 + i}`;
      return s
        ? `<i class="c ${s.state}" title="${esc(`${ip} | ${SLOTS[s.state][0]} | ${s.sn}${s.name ? ` | ${s.name}` : ''}${s.contract ? ` | ${s.contract}` : ''}`)}"></i>`
        : `<i class="c" title="${esc(`${ip} | libre`)}"></i>`;
    }).join('');
    return `<div class="card pool">
      <div class="head"><b>${esc(r.olt)}</b><span class="mono muted">PON ${esc(r.pon)}</span><span class="sp"></span>${r.libres === 0 ? '<span class="chip red"><i></i>Lleno</span>' : ''}${r.blocked ? '<span class="chip amber"><i></i>Bloqueado</span>' : ''}<span class="chip blue"><i></i>${esc(r.iface)}</span></div>
      <div class="mono muted">${esc(r.network)} | gateway ${esc(r.gateway)} | ${esc(r.range.first)} a ${esc(r.range.last)}</div>
      <div class="bar-row" style="grid-template-columns:1fr 78px"><div class="bar">${Object.keys(SLOTS).map((st) => `<i style="width:${(n(st) / r.pool_size) * 100}%;background:${SLOTS[st][1]}"></i>`).join('')}</div><b>${r.ocupados}/${r.pool_size}</b></div>
      <div class="cells">${cells}</div>
      <div class="row"><span class="muted">${r.libres} libres${r.relleno ? ` | ${r.relleno} de relleno` : ''}</span><span class="sp"></span>
        <div class="chips">
          ${r.libres ? `<button class="btn sm" title="Llenar el pool con servicios de relleno" data-act="pool-fill" data-olt="${esc(r.olt)}" data-pon="${esc(r.pon)}">${icon(ICONS.plus)}</button>` : ''}
          ${r.relleno ? `<button class="btn sm" title="Quitar el relleno" data-act="pool-release" data-olt="${esc(r.olt)}" data-pon="${esc(r.pon)}">${icon(ICONS.trash)}</button>` : ''}
          <button class="btn sm" title="${r.blocked ? 'Habilitar el PON' : 'Bloquear el PON (el alta responde 409)'}" data-act="pool-block" data-v="${r.blocked ? '0' : '1'}" data-olt="${esc(r.olt)}" data-pon="${esc(r.pon)}">${icon(r.blocked ? ICONS.unlock : ICONS.lock)}</button>
        </div></div>
    </div>`;
  };
  view(`<div class="toolbar">
      <select id="ro"><option value="">Todas las OLT</option>${olts.map((o) => `<option ${R.olt === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>
      <span class="chip blue"><i></i>${shown.length} pools</span><span class="chip"><i></i>${used} de ${capacity} IP en uso</span>
      <span class="sp"></span>
      <div class="legend row">${Object.entries(SLOTS).map(([st, [t, c]]) => `<div><i style="background:${c}"></i>${t} ${count(st)}</div>`).join('')}<div><i style="background:#e4e4ea"></i>Libre ${capacity - used}</div></div>
    </div>
    ${shown.length ? `<div class="grid g2">${shown.map(card).join('')}</div>` : '<div class="empty">Aun no hay pools: se crean solos con el primer servicio de cada PON</div>'}`);
}

export async function renderInterfaces() {
  const { interfaces } = await api('/interfaces');
  const phys = interfaces.filter((i) => i.type !== 'vlan');
  const vlans = interfaces.filter((i) => i.type === 'vlan');
  const total = phys.reduce((s, i) => s + i.servicios, 0);
  const live = phys.reduce((s, i) => s + i.en_linea, 0);
  const status = (s) => `<span class="chip ${s === 'UP' ? 'green' : 'red'}"><i></i>${esc(s)}</span>`;
  const row = (i) => {
    const pct = i.servicios ? (i.en_linea / i.servicios) * 100 : 0;
    const origins = i.pons.slice(0, 3).map((p) => `<span class="chip">${esc(p.olt)} ${esc(p.pon)}</span>`).join(' ') + (i.pons.length > 3 ? ` <span class="muted">+${i.pons.length - 3}</span>` : '');
    return `<tr>
      <td style="padding-left:${i.parent ? 28 : 10}px"><b class="mono">${esc(i.name)}</b></td>
      <td><span class="chip ${i.type === 'physical' ? 'blue' : ''}"><i></i>${esc(i.type === 'physical' ? 'Fisica' : i.type === 'vlan' ? 'VLAN' : i.type)}</span></td>
      <td>${status(i.status)}</td>
      <td class="mono">${esc(i.parent || '-')}</td>
      <td class="mono">${i.vlan_id ?? '-'}${i.vlan_proto ? ` <span class="muted">${esc(i.vlan_proto)}</span>` : ''}</td>
      <td class="mono">${i.ips.length ? i.ips.map(esc).join('<br>') : '<span class="muted">-</span>'}</td>
      <td>${origins || '<span class="muted">-</span>'}</td>
      <td style="min-width:150px"><div class="bar-row" style="grid-template-columns:1fr 54px"><div class="bar"><i style="width:${pct}%;background:#30b455"></i></div><b>${i.en_linea}/${i.servicios}</b></div></td></tr>`;
  };
  view(`<div class="grid g4">
      ${kpi('blue', 'interfaces', phys.length, 'Interfaces fisicas')}
      ${kpi('grey', 'redes', vlans.length, 'VLAN')}
      ${kpi('green', 'check', `${live}/${total}`, 'Servicios en linea')}
    </div>
    <table style="margin-top:14px"><thead><tr><th>Interfaz</th><th>Tipo</th><th>Estado</th><th>Padre</th><th>VLAN</th><th>IP / red</th><th>Origen (OLT y PON)</th><th>En linea</th></tr></thead>
    <tbody>${[...phys, ...vlans].map(row).join('')}</tbody></table>
    <p class="muted" style="margin-top:12px">Las VLAN se crean solas con el primer servicio de cada PON (C-VLAN = 100 + slot x 16 + puerto).</p>`);
}
