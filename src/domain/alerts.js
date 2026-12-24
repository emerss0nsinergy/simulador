import * as clock from './clock.js';

// Alertas y hallazgos de `doctor`, calculados de una instantanea de salud (ver monitoring.healthSnapshot).

/** Causa de que una ONT activa este sin enlace, segun la caida simulada que la afecta. */
export const causeOf = (outage) => (outage === 'pon' || outage === 'olt' ? 'los' : outage === 'ont-energia' ? 'dying_gasp' : 'unknown');

const LIGHT_TEXT = { too_weak: 'too weak', weak: 'weak', too_strong: 'too strong (add attenuation)' };

/**
 * [VIVO] Alertas de fibra: senal fuera de rango y ONT sin enlace por perdida de luz (los textos son los del BNG;
 * un PON entero sin luz se resume en una sola alerta). El BNG tambien emite `stranger`, que el simulador no modela.
 */
export function buildAlerts(snap) {
  const out = [];
  const lost = new Map();
  for (const o of snap.onts) {
    if (o.online) {
      out.push({
        severity: o.light === 'weak' ? 'info' : 'warning', type: 'fiber', olt: o.olt, fsp: o.pon, ont_id: o.ont_id,
        message: `OLT ${o.olt}: ONT ${o.pon} ${o.ont_id}: ${o.rx.toFixed(1)} dBm, ${LIGHT_TEXT[o.light]}`,
      });
    } else if (causeOf(o.outage) === 'los') {
      const key = `${o.olt}|${o.pon}`;
      lost.set(key, [...(lost.get(key) ?? []), o]);
    }
  }
  const dark = new Set(snap.olts.flatMap((e) => e.darkPorts.map((p) => `${e.name}|${p}`)));
  for (const [key, list] of lost) {
    const [olt, pon] = key.split('|');
    if (dark.has(key)) {
      out.push({ severity: 'warning', type: 'fiber', message: `OLT ${olt}: PON ${pon}: ${list.length} ONT(s) offline by loss of signal`, affected: list.length, olt, fsp: pon });
      continue;
    }
    for (const o of list) {
      out.push({
        severity: 'warning', type: 'fiber', olt, fsp: pon, ont_id: o.ont_id, down_since: Math.floor(new Date(o.at).getTime() / 1000),
        message: `OLT ${olt}: ONT ${pon} ${o.ont_id} offline by loss of signal since ${clock.utcText(o.at)}`,
      });
    }
  }
  return out;
}

/** Hallazgos de `doctor`: OLT sin respuesta, servicios en estados no operativos, PON sin luz y senal fuera de rango. */
export function buildFindings(snap, oltRows, stateRows) {
  const out = [];
  for (const o of oltRows) {
    if (!o.up) out.push({ severity: 'critical', area: 'olt', problem: `OLT ${o.name} did not respond`, detail: 'The collector could not open a session.', fix: 'Check connectivity with the OLT.' });
    if (o.readonly) out.push({ severity: 'info', area: 'olt', problem: `OLT ${o.name} is read-only`, detail: 'It accepts no adds or changes.', fix: 'Remove the readonly mark if it must be operated.' });
  }
  for (const r of stateRows.filter((x) => ['error', 'adopted', 'deleted'].includes(x.state))) {
    out.push({ severity: r.state === 'error' ? 'warning' : 'info', area: 'services', problem: `${r.n} service(s) in state ${r.state} on ${r.olt}`, detail: 'Not an operational state.', fix: 'Review the affected services.' });
  }
  for (const o of snap.olts) {
    for (const port of o.darkPorts.slice(0, 20)) {
      out.push({ severity: 'warning', area: 'olt', problem: `PON ${port} of ${o.name} has no ONT online`, detail: 'Possible fiber cut or power loss.', fix: 'Check the port and the fiber of the PON.' });
    }
    if (o.light.too_weak) out.push({ severity: 'warning', area: 'onu', problem: `${o.light.too_weak} ONT with a too weak signal on ${o.name}`, detail: 'Reception below -28 dBm.', fix: 'Check connectors and fiber attenuation.' });
    if (o.light.too_strong) out.push({ severity: 'warning', area: 'onu', problem: `${o.light.too_strong} ONT with a too strong signal on ${o.name}`, detail: 'Reception above -8 dBm.', fix: 'Add attenuation.' });
    if (o.light.weak) out.push({ severity: 'info', area: 'onu', problem: `${o.light.weak} ONT with a weak signal on ${o.name}`, detail: 'Reception between -25 and -28 dBm.', fix: 'Watch the trend.' });
  }
  return out;
}
