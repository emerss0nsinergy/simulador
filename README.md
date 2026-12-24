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

- Resumen: conteos, estado por OLT, reloj virtual, configuracion e instantaneas (guardar el estado actual, restaurar o eliminar; ver "Instantaneas").
- Servicios: tabla paginada con busqueda; crear servicio con SN, OLT, plan, IP, PON, ONT id, estado y en linea; suspender, reanudar y eliminar.
- OLT: crear (con chasis `MA5800-X2/X7/X15` y 8 o 16 puertos PON por tarjeta), cambiar arriba/abajo y solo lectura, y eliminar. Cada OLT muestra sus tarjetas (slot) con una celda por puerto PON: gris sin servicios, verde con servicios en linea, ambar si todos estan sin enlace. El PON de los formularios de servicio y de ONT libre es un selector con los puertos reales de la OLT elegida; un PON que no existe (`0/7/0`, `232/5445/34534`) se rechaza con 400, tambien en el `service-add` del ERP (mensaje en ingles con el rango del chasis). El frame es siempre 0. Las OLT sin chasis guardado usan `MA5800-X7` con 16 puertos.
- Pools IP: un pool por PON (el /24 de su red, IP = .2 + ONT id) con barra de uso y una cuadricula con cada IP: libre, en linea, sin enlace, suspendida u otro; el cursor sobre una celda muestra IP, SN, nombre y contrato. Se filtra por OLT. Cada tarjeta tiene tres botones: llenar el pool con servicios de relleno (el siguiente `service-add` del ERP responde 507), quitar ese relleno y bloquear o habilitar el PON (con el PON bloqueado el `service-add` responde 409); chips "Lleno" y "Bloqueado".
- Interfaces: la interfaz fisica (`bond0`) y las VLAN que cuelgan de ella, con estado, VLAN id, IP/red, OLT y PON de origen y servicios en linea. Es lo mismo que el ERP lee con `iface-list`, mas el uso.
- Fallos: incidentes de red (apagar un PON, cortar la OLT, ONT al azar sin enlace, una ONT concreta sin servicio por falta de energia, desconfigurada o danada, restaurar) y reglas de fallo del BNG (que error, demora o corte de conexion devuelve el simulador ante una accion del ERP, con probabilidad, numero de usos y contador de disparos).
- Servicios, columna Rx: potencia optica de cada ONT; el boton de senal fija un valor (dBm) para degradarla o la devuelve al valor calculado por SN.
- Planes: crear y eliminar (formato `plan_<bajada>_<subida>`).
- ONT libres: lista de ONT sin registrar (autofind), agregar y quitar.
- Bitacora: lo que el ERP pidio al simulador.

Tiempo real: el panel mantiene un flujo SSE con el simulador (indicador "En vivo" arriba a la derecha). Cuando el ERP escribe (`service-add`, `service-set`, suspender, reanudar, borrar, planes) o alguien cambia algo por `/__sim`, la pestana abierta se vuelve a leer sola; en Bitacora tambien aparecen las lecturas. No se repinta mientras hay una ventana abierta o se escribe en un campo (se aplica al cerrarla); el buscador de Servicios si se conserva. Si el flujo se corta, el indicador pasa a "Sin conexion" y se reconecta solo.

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

`GET /api?action=status` devuelve `router_version: "1.2.84"` (la version del router de laboratorio capturado) y ya no marca `simulated`: el ERP no debe poder distinguir el simulador del BNG real.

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
| `GET` / `POST /__sim/olts` | Lista (con `chassis` y `puertos` por tarjeta) y crea OLT (`chassis`, `ports`) |
| `PATCH` / `DELETE /__sim/olts/:name` | Edita (`up`, `readonly`, `operator`) o elimina una OLT |
| `GET /__sim/redes` | Pools de IP por PON con las ranuras ocupadas |
| `GET /__sim/interfaces` | Interfaces fisicas y VLAN con su uso |
| `GET /__sim/stream` | Flujo SSE de avisos de cambio (`event: cambio`); lo usa el panel, con la llave en `X-API-Key` |
| `GET` / `POST /__sim/planes`, `DELETE /__sim/planes/:name` | Planes con su uso |
| `GET` / `POST /__sim/ont`, `DELETE /__sim/ont/:olt/:sn` | ONT sin registrar |
| `POST /__sim/reloj` | `{"accion":"congelar"\|"reanudar"\|"avanzar","duracion":"3d"}` |
| `POST /__sim/config` | `estricto_autofind`, `latencia_olt_ms` |
| `GET /__sim/bitacora?accion=&limit=` | Lo que el ERP pidio al simulador |
| `GET /__sim/esperado?contrato=&caso=` | Resultado esperado de la migracion por contrato sembrado |
| `GET /__sim/eventos?servicio=` | Historial de cambios de un servicio |
| `POST /__sim/pausa` / `reanudar` | El simulador corta las conexiones sin responder |
| `GET` / `POST /__sim/fallas`, `PATCH` / `DELETE /__sim/fallas/:id` | Reglas de fallo: `action` (`*` o una accion del BNG), `olt` (vacio = todas), `kind` (`error`, `delay`, `drop`), `code`, `message`, `delay_ms`, `probability` (1-100), `remaining` (usos; vacio = sin limite), `enabled` |
| `GET /__sim/incidentes` | Incidentes activos (PON caidos, OLT caidas, ONT sin enlace) |
| `POST /__sim/incidentes/pon-caido` | `{olt, pon}`: todas las ONT del puerto quedan sin enlace |
| `POST /__sim/incidentes/olt-caida` | `{olt}`: la OLT deja de responder y sus ONT caen |
| `POST /__sim/incidentes/onts-sin-enlace` | `{count, olt?}`: esa cantidad de ONT en linea pierde el enlace |
| `POST /__sim/incidentes/ont-sin-servicio` | `{id, causa}`: una ONT en linea queda sin enlace, trafico ni respuesta; `causa` = `energia`, `configuracion` o `danada` |
| `POST /__sim/incidentes/restaurar` | `{id?, olt?, pon?}`: devuelve lo caido (`id` = una sola ONT; sin cuerpo, todo) |
| `POST /__sim/redes/llenar` | `{olt, pon, dejar_libres?}`: ocupa las ranuras libres del PON con servicios de relleno (caso `RELLENO`, plan mas barato, SN `HWTC...` estables); deja libres las `dejar_libres` de id mas alto |
| `POST /__sim/redes/liberar-relleno` | `{olt?, pon?}`: borra el relleno (de un PON, de una OLT o todo) |
| `POST /__sim/redes/bloquear` | `{olt, pon, blocked}`: marca el PON como inutilizable (`service-add` responde 409) o lo habilita; el PON existe desde su primer servicio |
| `GET /__sim/instantaneas` | Lista de instantaneas |
| `POST /__sim/instantaneas` | `{nombre, etiqueta?, reemplazar?, incluir_bitacora?}`: guarda el estado actual |
| `POST /__sim/instantaneas/:nombre/restaurar` | Vuelve a ese estado |
| `DELETE /__sim/instantaneas/:nombre` | Elimina la instantanea |

## Que esta implementado

- Acciones: `status`, `plan-list|add|del`, `service-list|get|add|set|del|suspend|resume|unregistered`.
- Lecturas: `networks`, `ip-info`, `iface-list`, `active`, `connected`, `alerts`, `doctor`, `health`, `olt-ont-optical`, `olt-ont-reboot`, `list` (clientes por MAC, vacio) y `get`; REST `GET /olts`, `/health`.
- Graficas: `GET /graph/oltport`, `/graph/:target` y `/services/:id/graph` devuelven un PNG de 897x322 generado sin dependencias (serie determinista con curva diaria; sin textos en los ejes). Periodos `hour|day|week|month|year` (`quarter` y `2years` solo con `source=olt`). Un servicio con menos de 5 minutos de reloj virtual responde 404 "No RRD data", como el BNG real.
- Senal optica: cada ONT tiene una recepcion calculada por SN (estable) que se puede fijar desde el panel. Clases `good`, `weak` (de -25 a -28 dBm), `too_weak` (bajo -28) y `too_strong` (sobre -8) [INF los umbrales]; `health` cuenta los niveles y lista las 5 mas debiles, y `alerts` reporta senal fuera de rango y PON u ONT sin luz.
- Reinicio de ONT (`olt-ont-reboot`): la ONT queda sin enlace 60 segundos del reloj virtual y vuelve sola; si ya estaba sin enlace responde 409.
- Fallos inyectables: reglas globales (antes de cualquier accion) o por OLT (al abrir la sesion con la OLT); un error devuelve el codigo con el cuerpo `{ok:false, code, error}`, la demora retrasa la respuesta y el corte destruye la conexion.
- Respuestas de escritura segun la doc [DOC]: `service-add` responde 201 con `message: "Service created"` (200 con `existing: true` si el `ref` ya tenia servicio); `service-set` trae `message: "Service updated"` y, con cambio de plan, `olt: "ONT moved to the new plan on the OLT"`, y responde 400 si no se pide ningun cambio; `service-suspend` y `service-resume` traen `message` y `olt`.
- `live` trae `iface_exists`, `link` (siempre `up`), `online`, `mac`, `neigh_state` y `lease` `{state:"active", mac, ends, hostname}` con la ONT en linea (`ends` en formato `YYYY/MM/DD HH:MM:SS`); no trae contadores de bytes. `active` trae un `summary` (con `registered` en 0: solo cuenta clientes por MAC), una fila por servicio con `hostname`, `neigh_state`, `status` (`online`, `recent` si cayo hace menos de 10 minutos u `offline`), `adopted`, `service` y `service_state`, y `dynamic_leases` vacio.
- Un servicio adoptado se publica como `state: "active"` con `adopted: true`, `take`, `devices`, `ref` igual al SN y sin contrato ni IP propia; el filtro `state=active` de `service-list` lo incluye. Una OLT o un estado inexistente en `service-list` y `service-unregistered` da lista vacia, no 404.
- El id de un servicio nunca se reutiliza: tras una baja, el mismo SN recibe otro `svc_...` (los ids dados de baja se guardan en `service_id_tombstones`). Sembrar y reiniciar el escenario vacian esa lista, asi que los ids estables por SN siguen valiendo tras un reset.
- Acciones de escritura no modeladas (`vlan-add`, `add`, `delete`, `set-plan`, `set-expires`, `suspend`, `resume`) responden 501.

Reglas marcadas `[INF]` en `src/domain/` y `src/http/bng/` son deducciones no verificadas contra el BNG real (entre ellas los umbrales de senal y los nombres de los campos opticos).

## Contrato con el BNG real

Regla: el simulador entrega la misma forma que el BNG real; el ERP no debe poder distinguirlos. `test/muestras/` guarda la forma (claves y tipos, nunca valores ni datos de clientes) de cada respuesta de lectura capturada el 2026-12-24 del router de laboratorio, y `test/contract.test.js` compara con ellas lo que el simulador responde (`test/contract/fixtures.js` arma los datos de ejemplo). Una muestra nueva sin caso, o una respuesta con claves de mas o de menos o de otro tipo, rompe la prueba. Un campo cuyo unico tipo observado fue `null` se acepta de cualquier tipo.

Quedan fuera de la copia exacta, a proposito:

- Las escrituras (`service-add|set|del|suspend|resume`, `olt-ont-reboot`, `plan-add|del`): no se capturaron; su forma sigue la doc [DOC] y deducciones [INF].
- `service-get` sin `id`: el BNG real devuelve un servicio al azar; el simulador responde 400.
- `list`/`get` de clientes por MAC (rama obsoleta del ERP) y las acciones `501` de la lista anterior.
- Valores sin equivalente en el simulador: `ip-info.unregistered_seen` y `active.dynamic_leases` siempre vacios, alertas `stranger`, el catalogo `compatibility` de `GET /olts`, y las areas `network`, `server` y `services` de `/health` (un servidor sano fijo) [INF].
- Los textos de las alertas y los hallazgos de `doctor` de la doc se copian donde se vieron en vivo; los demas son deducidos.

## Instantaneas

Una instantanea guarda un punto fijo del simulador para repetir una prueba: OLT, PON, planes, servicios, ONT libres, historial de cambios, casos esperados, reglas de fallo, ids dados de baja, el reloj virtual (como instante: al restaurar sigue desde ese momento) y las banderas (`pausado` no se restaura). La bitacora de peticiones solo entra con `incluir_bitacora` y, al restaurar, la actual no se toca si la instantanea no la trae. Cada una vive en un esquema `snap_<nombre>` de la misma base (maximo 10, nombre en minusculas, numeros y guion bajo).

- Antes de `sembrar` y de `reset` el simulador guarda sola `auto_previo` (una sola, se sobrescribe; no se guarda si no hay servicios) para poder deshacer.
- Es solo del simulador: los vinculos del ERP quedan en su base. Para repetir una prueba completa restaure tambien la base del ERP al mismo punto; como los `svc_...` son estables por SN, ambos encajan.
- Antes de restaurar conviene poner el simulador en "Pausado" o detener al ERP: la restauracion vacia y vuelve a llenar las tablas, y una peticion en curso podria fallar con 500.
- `docker compose down -v` borra el volumen y con el las instantaneas.

## Estructura del codigo

Capas con dependencias en un solo sentido (arquitectura hexagonal ligera: el dominio no conoce Express ni PostgreSQL):

```
src/
  index.js            raiz de composicion: valida la llave, prepara el esquema, arranca el planificador y el servidor
  config.js           variables de entorno
  domain/             reglas puras, sin E/S: rules, sn, clock, errors, optical, topology, traffic, seedData, alerts,
                      routerHealth, oltCompat
  infrastructure/     db, events (bus de avisos), oltSession (cola por OLT + latencia), png, repositories/*
  application/        casos de uso: provisioning, manualServices, catalog, networks, monitoring, graphs,
                      scenarios, faults, seeding, simulation, maintenance (planificador cada 5 s), session
  http/               adaptadores: app, middleware, bng/ (API del BNG: params, presenters, actions, rest, router),
                      control/ (API /__sim por tema, views)
public/               panel: modulos ES (js/core, main, forms, stream, views/*) y panel.css
db/init.sql           esquema idempotente (se aplica al arrancar)
```

Regla de cambio: una accion nueva del BNG se agrega en `http/bng/actions.js` llamando a un caso de uso; la logica va en `application/` y el SQL en `infrastructure/repositories/`. Una regla de negocio pura va en `domain/` con su prueba.

## Pruebas

`npm test` (node:test; reglas puras de `domain/`, siembra, topologia, senal, graficas, PNG, relleno de pools, instantaneas y el contrato con el BNG real; no necesita base de datos). En Node 24 `node --test test/` ya no expande carpetas: use `node --test test/*.test.js`.

Scripts de `package.json`: `start` (servidor), `dev` (servidor con recarga), `docker:dev` (contenedores con recarga), `test`.
