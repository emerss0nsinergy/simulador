import { api, app, donut, esc, icon, ICONS, kpi, paintPill, view } from '../core.js';

export async function renderResumen() {
  const [est, olts, snaps] = await Promise.all([api('/estado'), api('/olts'), api('/instantaneas')]);
  app.paused = est.config.pausado;
  paintPill();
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
  const snapRow = (s) => `<div class="bar-row" style="grid-template-columns:1fr auto">
      <div><b>${esc(s.nombre)}</b>${s.automatica ? ' <span class="chip blue"><i></i>Auto</span>' : ''}${s.congelada ? ' <span class="chip"><i></i>Reloj congelado</span>' : ''}
        <div class="muted">${s.etiqueta ? `${esc(s.etiqueta)} | ` : ''}${esc(s.instante_virtual)} | ${s.conteos.services} servicios</div></div>
      <div class="chips"><button class="btn sm" title="Restaurar" data-act="snap-restore" data-id="${esc(s.nombre)}">${icon(ICONS.play)}</button>
        <button class="btn sm" title="Eliminar" data-act="snap-del" data-id="${esc(s.nombre)}">${icon(ICONS.trash)}</button></div></div>`;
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
      <div class="card" style="grid-column:1/-1"><div class="row"><h3 style="margin:0">Instantaneas</h3><span class="sp"></span><button class="btn sm" title="Guardar el estado actual" data-act="snap-new">${icon(ICONS.plus)}</button></div>
        <div class="bars" style="margin-top:10px">${snaps.instantaneas.map(snapRow).join('') || '<div class="empty">Sin instantaneas</div>'}</div></div>
    </div>
    ${run ? `<p class="muted" style="margin-top:14px">Escenario: ${esc(run.perfil ?? run.origen)} | semilla ${esc(run.semilla)} | ${esc(new Date(run.at).toLocaleString())}</p>` : ''}`);
}
