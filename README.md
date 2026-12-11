# Simulador del BNG DTVSOL

Servidor Express (puerto 8080) con base de datos PostgreSQL propia en contenedor y un panel web. Imita la API del BNG que consume el ERP Sinergy para probar la migracion ISP-365 a ERP y el ciclo de vida de servicios GPON sin equipos reales. Solo para desarrollo. Diseno: `disenos/activos/2026-12-11-diseno-simulador-bng.md`.

## Arranque

Opcion A, todo en contenedores (base y simulador):

```
cd simulador-bng
docker compose up -d --build
```

Opcion B, solo la base en contenedor y el simulador en el equipo:

```
cd simulador-bng
docker compose up -d postgres     # contenedor simbng-postgres, 127.0.0.1:55432
npm install
npm start                         # aplica db/init.sql y escucha en http://127.0.0.1:8080
```

Los valores por defecto funcionan sin `.env`; para cambiarlos copie `.env.example` a `.env`. `docker compose down` apaga conservando los datos; `docker compose down -v` borra el volumen (todo el estado).

## Trabajar con cambios al codigo

El simulador cambia seguido. Elija una de estas formas; ninguna exige reconstruir la imagen a mano en cada cambio.

| Forma | Comando | Que pasa al guardar un archivo |
|---|---|---|
| Contenedor con recarga automatica (recomendada) | `npm run docker:dev` (o `docker compose up --build --watch`) | `src/` y `db/` se copian al contenedor y se reinicia solo el simulador; `public/` y `perfiles/` se copian sin reiniciar (refresque el panel); `package.json` o `package-lock.json` reconstruyen la imagen |
| Base en contenedor, servidor en el equipo | `docker compose up -d postgres` y luego `npm run dev` | Node reinicia el servidor solo al guardar (`node --watch`) |
| Reconstruccion manual | `docker compose up -d --build simulador` | Reconstruye solo la imagen del simulador; la base y sus datos no se tocan |

Notas:
- Con `--watch` la terminal queda mostrando los registros; deje esa ventana abierta. `Ctrl+C` detiene los contenedores (los datos se conservan); para volver a levantarlos use el mismo comando.
- Los datos viven en el volumen de la base, asi que reiniciar o reconstruir el simulador no borra servicios, OLT ni planes.
- Requiere Docker Compose 2.22 o superior (`docker compose version`).
- Un cambio en `db/init.sql` se aplica al reiniciar el simulador (es idempotente y solo agrega objetos que falten). Si necesita cambiar una tabla ya creada, hace falta una sentencia `ALTER` en ese archivo o `docker compose down -v` para empezar de cero.
- Si algo queda raro tras muchos cambios, `docker compose up -d --build --force-recreate simulador` lo deja limpio sin tocar la base.
- Los cambios de `.env` y de variables del compose no se recargan solos: `docker compose up -d` los vuelve a leer.

## Panel

`http://127.0.0.1:8080/panel/` (pide la llave `SIM_API_KEY`, por defecto `sim-bng-local-key`). Pestanas:

- Resumen: conteos, estado por OLT, reloj virtual y configuracion.
- Servicios: tabla paginada con busqueda; crear servicio con SN, OLT, plan, IP, PON, ONT id, estado y en linea; suspender, reanudar y eliminar.
- OLT: crear, editar (arriba/abajo, solo lectura) y eliminar OLT manualmente.
- Planes: crear y eliminar (formato `plan_<bajada>_<subida>`).
- ONT libres: lista de ONT sin registrar (autofind), agregar y quitar.
- Bitacora: lo que el ERP pidio al simulador.

Si se da IP y no PON, el PON se deduce de la IP (un /24 por PON dentro de 100.64.0.0/10, IP = .2 + ont_id).

## Conectar el ERP

Ya aplicado en `erpSinergy-backend/.env` (las variables del BNG real quedaron comentadas con la marca `[BNG-REAL desactivado para usar el simulador]`):

```
BNG_PROVISIONING_ADAPTER=dtvsol
BNG_BASE_URL=http://127.0.0.1:8080
BNG_API_KEY=<SIM_API_KEY del simulador>
BNG_GPON_SERVICES_ENABLED=true
```

Reinicie el backend. Para volver al BNG real, comente las dos lineas del simulador y quite la marca de las originales.

Notas: `olts.bngName` del ERP debe coincidir con los nombres del simulador (`SIM-OLT-01..03`, y `SIM-OLT-04` en solo lectura) o crearlos desde el panel. Con `SUBSCRIBER_LIFECYCLE_ADAPTER=bng` los cortes y reconexiones por mora tambien van al simulador. Los cron del ERP (detector de eventos masivos, deriva GPON) leeran el simulador.

`GET /api?action=status` devuelve `router_version: "1.2.65-sim"` y `simulated: true`.

## Sembrar un escenario

Desde ISP-365 (export de solo lectura, ver `sql/export-isp365.sql`; el archivo va en `datos/`, ignorado por git):

```
curl -X POST http://127.0.0.1:8080/__sim/sembrar -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"origen":"export","archivo":"datos/isp365.csv","perfil":"migracion-mixta","semilla":1}'
```

Sintetico por volumen:

```
curl -X POST http://127.0.0.1:8080/__sim/sembrar -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"origen":"sintetico","servicios":5000,"perfil":"migracion-mixta","semilla":42}'
```

Sembrar reemplaza servicios, ONT sin registrar, historial y casos. Conserva OLT, PON y planes, y los `svc_...` son estables por SN, asi que los vinculos que el ERP ya guardo siguen validos. Perfiles en `perfiles/`.

## API de control (`/__sim`, misma llave en `X-API-Key`)

| Ruta | Efecto |
|---|---|
| `POST /__sim/reset` | Vacia el escenario. `?todo=1` tambien PON, planes y OLT; `?bitacora=1` la bitacora |
| `POST /__sim/sembrar` | Ver arriba |
| `GET /__sim/estado` | Conteos, reloj, banderas, escenario cargado |
| `GET /__sim/servicios?q=&olt=&estado=&limit=&offset=` | Consulta paginada (devuelve `total`) |
| `POST /__sim/servicios` | Crea un servicio a mano: `sn`, `olt`, `plan`, `ip`, `pon`, `ont_id`, `state`, `online`, `ref`, `expires` |
| `DELETE /__sim/servicios/:id` | Elimina un servicio |
| `POST /__sim/servicio/:id` | Cambia un servicio por fuera del ERP: `state`, `online`, `plan`, `name`, `contract`, `expires` |
| `GET` / `POST /__sim/olts` | Lista y crea OLT |
| `PATCH` / `DELETE /__sim/olts/:name` | Edita (`up`, `readonly`, `operator`) o elimina una OLT |
| `GET` / `POST /__sim/planes`, `DELETE /__sim/planes/:name` | Planes con su uso |
| `GET` / `POST /__sim/ont`, `DELETE /__sim/ont/:olt/:sn` | ONT sin registrar |
| `POST /__sim/reloj` | `{"accion":"congelar"\|"reanudar"\|"avanzar","duracion":"3d"}` |
| `POST /__sim/config` | `estricto_autofind`, `latencia_olt_ms` |
| `GET /__sim/bitacora?accion=&limit=` | Lo que el ERP pidio al simulador |
| `GET /__sim/esperado?contrato=&caso=` | Resultado esperado de la migracion por contrato sembrado |
| `GET /__sim/eventos?servicio=` | Historial de cambios de un servicio |
| `POST /__sim/pausa` / `reanudar` | El simulador corta las conexiones sin responder |

## Que esta implementado

- Acciones: `status`, `plan-list|add|del`, `service-list|get|add|set|del|suspend|resume|unregistered`.
- Lecturas: `networks`, `ip-info`, `iface-list`, `active`, `connected`, `alerts`, `doctor`, `health`, `olt-ont-optical`, `olt-ont-reboot`, `list` (clientes por MAC, vacio) y `get`; REST `GET /olts`, `/health`, `/graph/*` (404 JSON "No RRD data").
- Acciones de escritura no modeladas (`vlan-add`, `add`, `delete`, `set-plan`, `set-expires`, `suspend`, `resume`) responden 501.
- Pendiente: fallos inyectables por regla (`fault_rules`); por ahora solo pausa, latencia por OLT y OLT caida.

Reglas marcadas `[INF]` en `src/actions.js`, `src/readers.js` y `src/rules.js` son deducciones no verificadas contra el BNG real.

## Pruebas

`npm test` (node:test, solo reglas puras; no necesita base de datos).

Scripts de `package.json`: `start` (servidor), `dev` (servidor con recarga), `docker:dev` (contenedores con recarga), `test`.
