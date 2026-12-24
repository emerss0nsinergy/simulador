import * as clock from '../domain/clock.js';
import * as services from '../infrastructure/repositories/services.js';
import * as olts from '../infrastructure/repositories/olts.js';
import { pool } from '../infrastructure/db.js';
import { renderChart } from '../infrastructure/png.js';
import { BngError } from '../domain/errors.js';
import { macFor } from '../domain/rules.js';
import { MIN_SAMPLE_AGE_S, PERIODS, seriesFor, sumSeries } from '../domain/traffic.js';

// Graficas de trafico: PNG generado al vuelo con datos deterministas (el BNG real las dibuja desde RRD).

const POINTS = 150;
const MAX_MEMBERS = 100; // una interfaz o un puerto muy poblado se estima con una muestra de sus servicios
const GREEN = '#30b455';
const BLUE = '#0a84ff';

const noSamples = (what) => new BngError(404, `No RRD data for ${what} yet`);

function checkPeriod(period) {
  if (!(period in PERIODS)) throw new BngError(400, `Invalid period '${period}' (hour, day, week, month, year, quarter, 2years)`);
  return period;
}

const online = (s) => Boolean(s.online && s.state === 'active');
const chart = (rx, tx) => renderChart([{ values: rx, color: GREEN }, { values: tx, color: BLUE }]);

function aggregate(members, period, what) {
  if (!members.length) throw noSamples(what);
  const at = clock.now();
  const sample = members.slice(0, MAX_MEMBERS);
  const parts = sample.map((s) => seriesFor(s.id, { period, at, online: online(s), points: POINTS }));
  const sum = sumSeries(parts, POINTS);
  const scale = members.length / sample.length;
  return chart(sum.rx.map((v) => v * scale), sum.tx.map((v) => v * scale));
}

/** `GET /services/:id/graph?period=&source=`; `source` router (defecto), olt o errors. */
export async function serviceGraph(key, { period = 'day', source = 'router' } = {}) {
  checkPeriod(period);
  if (!['router', 'olt', 'errors'].includes(source)) throw new BngError(400, `Invalid source '${source}'`);
  if (source === 'router' && (period === 'quarter' || period === '2years')) {
    throw new BngError(400, `Period '${period}' only exists for OLT graphs (source olt or errors)`);
  }
  const row = await services.findService(pool, key);
  if (!row) throw new BngError(404, 'No such service', {}, 'bare'); // [VIVO] cuerpo `{error}` sin ok ni code
  const age = (clock.now() - new Date(row.created)) / 1000;
  if (age < MIN_SAMPLE_AGE_S) throw noSamples(`service ${row.id}`);
  const s = seriesFor(`${row.id}|${source}`, { period, at: clock.now(), createdAt: row.created, online: online(row), points: POINTS, peak: source === 'errors' ? 0.05 : null });
  return chart(s.rx, s.tx);
}

/** `GET /graph/oltport?olt=&port=&period=`: puerto PON `F/S/P` o tarjeta completa `F/S`. */
export async function portGraph({ olt, port, period = 'day' }) {
  checkPeriod(period);
  if (!olt || !port) throw new BngError(400, "Parameters 'olt' and 'port' are required");
  if (!(await olts.getOlt(olt))) throw new BngError(404, `No OLT '${olt}' registered`);
  const members = (await services.snapshot()).filter((s) => s.olt === olt && (s.pon === port || s.pon.startsWith(`${port}/`)));
  return aggregate(members, period, `${olt} ${port}`);
}

/** `GET /graph/:target?period=`: interfaz (`vlan108`, `bond0`) o MAC de un servicio. */
export async function targetGraph(target, { period = 'day' } = {}) {
  checkPeriod(period);
  const rows = await services.snapshot();
  if (/^(vlan\d+|bond\d+)$/.test(target)) {
    const members = rows.filter((s) => target.startsWith('bond') || s.iface === target);
    return aggregate(members, period, `interface ${target}`);
  }
  if (/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(target)) {
    const mac = target.toUpperCase().replace(/-/g, ':');
    const hit = rows.find((s) => macFor(s.sn) === mac);
    if (!hit) throw new BngError(404, `No client '${target}'`);
    return serviceGraph(hit.id, { period });
  }
  throw new BngError(400, `Invalid target '${target}' (MAC or interface name)`);
}
