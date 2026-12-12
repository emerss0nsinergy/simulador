// M10. Relaciona los servicios tecnicos del ERP con los servicios del simulador por la MAC, que es la llave con la que el
// modulo mass-events (detector de caidas) cruza lo que devuelve `active` del BNG con los contratos del ERP.
//
// Por que hace falta: el BNG (y el simulador) devuelve en `active` solo la MAC de cada servicio, sin id. El detector la busca en
// ges_service_link_state, que se arma desde technical_services.mac (12 hex) + OLT + frame/slot/port. Los servicios GPON dados de
// alta por el ERP no guardan MAC ni frame/slot/port (solo bngServiceId y oltPath), asi que el detector no asocia ninguno.
//
// Que hace (solo datos, no toca codigo del ERP): para cada servicio del simulador con un servicio tecnico del ERP que tenga el
// mismo bngServiceId, guarda la MAC que el simulador entrega en `active` (la misma que ve el detector) y completa
// frame/slot/port desde oltPath si estan vacios. No pisa una MAC ya guardada: la lista aparte como diferente.
//
// Uso (Git Bash, en esta carpeta; el simulador debe estar levantado):
//   node M10-vincular-mac-simulador.mjs             muestra lo que haria
//   node M10-vincular-mac-simulador.mjs --aplicar   lo aplica en la base del ERP (contenedor erpsinergy-backend-postgres)
// Opciones: --url http://127.0.0.1:8080  --key <llave>

import { spawnSync } from 'node:child_process';
import { macFor } from '../../simulador-bng/src/domain/rules.js'; // la misma regla con la que el simulador arma la MAC de `active`

const args = process.argv.slice(2);
const valor = (nombre, def) => {
  const i = args.indexOf(`--${nombre}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const URL_BASE = valor('url', process.env.SIM_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const LLAVE = valor('key', process.env.SIM_API_KEY ?? 'sim-bng-local-key');
const headers = { 'X-API-Key': LLAVE };

// Servicios del simulador (id svc_..., SN, OLT y PON).
async function serviciosDelSimulador() {
  const filas = [];
  for (let offset = 0; ; offset += 1000) {
    const r = await fetch(`${URL_BASE}/__sim/servicios?limit=1000&offset=${offset}`, { headers });
    if (!r.ok) throw new Error(`simulador respondio ${r.status}`);
    const j = await r.json();
    filas.push(...j.services);
    if (!j.services.length || filas.length >= j.total) break;
  }
  return filas;
}

const servicios = await serviciosDelSimulador();

const filas = servicios.map((s) => ({ svc: s.id, mac: macFor(s.sn), olt: s.olt, pon: s.pon }));
console.log(`Servicios en el simulador: ${servicios.length}`);

const valores = filas.map((f) => `('${f.svc}', '${f.mac}')`).join(',\n  ');
const sql = `
BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
CREATE TEMP TABLE _m (svc text, mac text) ON COMMIT DROP;
INSERT INTO _m VALUES
  ${valores};

\\echo '== Servicios tecnicos del ERP ligados a un servicio del simulador =='
SELECT count(*) AS ligados,
       count(*) FILTER (WHERE ts.mac IS NULL) AS sin_mac,
       count(*) FILTER (WHERE ts.mac IS NOT NULL AND upper(replace(ts.mac, ':', '')) <> upper(replace(m.mac, ':', ''))) AS mac_distinta
  FROM technical_services ts JOIN _m m ON m.svc = ts."bngServiceId";

UPDATE technical_services ts
   SET mac = m.mac,
       frame = coalesce(ts.frame, CASE WHEN ts."oltPath" ~ '^[0-9]+/[0-9]+/[0-9]+$' THEN split_part(ts."oltPath", '/', 1)::smallint END),
       slot  = coalesce(ts.slot,  CASE WHEN ts."oltPath" ~ '^[0-9]+/[0-9]+/[0-9]+$' THEN split_part(ts."oltPath", '/', 2)::smallint END),
       port  = coalesce(ts.port,  CASE WHEN ts."oltPath" ~ '^[0-9]+/[0-9]+/[0-9]+$' THEN split_part(ts."oltPath", '/', 3)::smallint END),
       "updatedAt" = now()
  FROM _m m
 WHERE m.svc = ts."bngServiceId" AND ts.mac IS NULL;

UPDATE technical_services ts
   SET frame = split_part(ts."oltPath", '/', 1)::smallint, slot = split_part(ts."oltPath", '/', 2)::smallint,
       port = split_part(ts."oltPath", '/', 3)::smallint, "updatedAt" = now()
  FROM _m m
 WHERE m.svc = ts."bngServiceId" AND ts.mac IS NOT NULL AND (ts.frame IS NULL OR ts.slot IS NULL OR ts.port IS NULL)
   AND ts."oltPath" ~ '^[0-9]+/[0-9]+/[0-9]+$';

\\echo '== Resultado =='
SELECT count(*) AS servicios_con_mac_y_pon,
       count(*) FILTER (WHERE upper(replace(ts.mac, ':', '')) = upper(replace(m.mac, ':', ''))) AS mac_igual_a_la_del_simulador
  FROM technical_services ts JOIN _m m ON m.svc = ts."bngServiceId"
 WHERE ts.mac IS NOT NULL AND ts.frame IS NOT NULL AND ts.slot IS NOT NULL AND ts.port IS NOT NULL;
COMMIT;
`;

if (!args.includes('--aplicar')) {
  console.log('\nSimulacion: no se escribio nada. Ejecute con --aplicar para guardar la MAC y el PON en technical_services.');
  process.exit(0);
}
const r = spawnSync('docker', ['exec', '-i', 'erpsinergy-backend-postgres', 'psql', '-U', 'erp_user', '-d', 'erp_sinergy', '-v', 'ON_ERROR_STOP=1'], {
  input: sql,
  encoding: 'utf8',
});
process.stdout.write(r.stdout ?? '');
if (r.status !== 0) {
  process.stderr.write(r.stderr ?? '');
  process.exit(1);
}
