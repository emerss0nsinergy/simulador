# Guía de pruebas masivas de corte y reconexión (lote PMORA)

Entorno: desarrollo, ERP contra el simulador del BNG (`simulador-bng/`). Los scripts están en `scripts-pruebas-mora/masivo/`.

## 1. Qué se prueba y con qué

El lote crea 150 contratos nativos de fibra GPON, con facturación, suscripción en el motor de mora y servicio en el simulador del BNG. Cada contrato queda en una situación distinta (al día, por cortar, en gracia, con promesa, suspendido, congelado) para probar de forma masiva dos cosas:

- Corte automático: el tick del motor de mora corta en el BNG los contratos vencidos que cumplen todas las condiciones, y deja sin cortar los que no.
- Reconexión automática: al pagarse la deuda, el motor reconecta los servicios suspendidos.

Los mismos registros sirven después para fallas masivas (están repartidos en 3 OLT y 12 PON), pero esa guía no está incluida aquí.

Todos los contratos se identifican por el número `PMORA-0001` a `PMORA-0150` y por `contracts.observations = 'PMORA|<CATEGORIA>'`.

## 2. Contenido del lote

| Categoría | Contratos | Situación inicial | Resultado esperado |
|---|---:|---|---|
| AL_DIA_PAGADA | 30 | Factura pagada, motor ACTIVE | Sin cambios |
| AL_DIA_VIGENTE | 20 | Factura vigente que vence en 8 a 20 días | Sin cambios |
| POR_CORTAR | 30 | Vencida hace 5 a 12 días, con preaviso enviado, sin promesa | El tick la corta: SUSPENDED/CUT en el motor, suspended en el BNG |
| EN_GRACIA | 10 | Vencida hace 1 a 3 días | No se corta hoy; se corta a las 00:00 de su fecha de corte o al adelantar el tiempo (M5) |
| SIN_PREAVISO | 8 | Vencida, sin preaviso enviado | No se corta en el primer tick: el tick les envía el preaviso (con notificaciones encendidas) y el corte llega 5 días después |
| PROMESA_VIGENTE | 12 | Vencida con promesa de pago PENDING | No se corta mientras la promesa esté vigente; el corte cae a las 00:00 del día siguiente a la promesa |
| PROMESA_INCUMPLIDA | 5 | Vencida con promesa BROKEN | El tick la corta |
| SUSPENDIDO_MORA | 20 | Ya cortada por mora (motor SUSPENDED, BNG suspended) | Pagar (M6) y el tick la reconecta |
| SUSPENDIDO_PARCIAL | 5 | Ya cortada, con pago parcial | Pagar el saldo (M6) y el tick la reconecta |
| CONGELADO | 7 | Congelamiento SAC activo, sin deuda | El motor no la toca; el BNG la tiene suspendida |
| CONGELADO_CON_DEUDA | 3 | Congelada y con factura vencida | El motor la marca SUSPENDED/CUT pero no toca la red: queda `network_error_code = HELD_BY_OTHER` y el BNG sigue suspendido por el congelamiento |

Reparto de infraestructura:

- 3 OLT: SIM-OLT-01, SIM-OLT-02 y SIM-OLT-03 (SVLAN 1001, 1002 y 1003), con 4 PON cada una (0/1/0, 0/1/1, 0/2/0, 0/2/1). Son 12 PON con 12 a 13 contratos cada uno. La tarjeta 0 no se usa a propósito, para no chocar con servicios ya creados a mano en el simulador.
- 3 planes de velocidad: PM Internet 100M, 200M y 300M ($60.000, $80.000 y $100.000), enlazados a los planes del BNG `plan_100_50`, `plan_200_100` y `plan_300_150`.
- 150 clientes (titulares) con cédula `99########` y correo de ejemplo `pmoraNNNN@example.invalid` (dominio no real); `M9-cambiar-correo.sql` los cambia por una dirección real de pruebas.
- Cada contrato tiene 1 o 2 facturas históricas pagadas, además de la factura actual según su categoría, ciclo de facturación nativo (`billing_schedules` en modo ACTIVE) y suscripción con `control_plane = SINERGY`.

Las fechas se calculan con la fecha del día de la carga (`current_date`), por eso el lote debe usarse el mismo día en que se crea.

## 3. Requisitos previos

1. Simulador levantado con el código actual (incluye OLT con chasis y validación de PON). Si hubo cambios: `docker compose up -d --build simulador` en `simulador-bng/`, o `npm run docker:dev`.
2. Base de datos del ERP arriba (contenedor `erpsinergy-backend-postgres`).
3. Backend del ERP con estas variables (ya están así en el `.env` actual salvo la última recomendación):
   - `LIFECYCLE_TICK_ENABLED=true` y `LIFECYCLE_NETWORK_ENABLED=true`
   - `BNG_PROVISIONING_ADAPTER=dtvsol`, `BNG_GPON_SERVICES_ENABLED=true`, `SUBSCRIBER_LIFECYCLE_ADAPTER=bng`
   - `LIFECYCLE_MAX_PCT=100` y `LIFECYCLE_MAX_ACTIONS_PER_TICK=200` (la configuración del tenant también tiene 200 y 100 %)
   - `LIFECYCLE_NOTIFICATIONS_ENABLED`: con `true` el tick envía el preaviso de SIN_PREAVISO a direcciones `@example.invalid` (fallan o se descartan, el registro queda como enviado). Si no quiere ese envío, déjela en `false`: SIN_PREAVISO quedará sin cortar. Avisos `Sin plantilla activa` en la consola son normales: usa el texto predeterminado.
   - `LIFECYCLE_TICK_CRON` define cada cuánto actúa el motor (hoy `*/3 * * * *`, cada 3 minutos).
4. El simulador y el ERP deben estar de acuerdo en la llave (`X-API-Key`, por defecto `sim-bng-local-key`). Si cambió la llave, use `--key` o la variable `SIM_API_KEY` en M3.

El backend y el simulador los levanta usted; estos scripts no los inician.

## 4. Orden de ejecución

Todo desde la carpeta `scripts-pruebas-mora/masivo` en Git Bash.

### Paso 1. Generar el lote (opcional, ya viene generado)

```bash
node M0-generar-lote.mjs                      # 150 contratos, semilla 1
node M0-generar-lote.mjs --cantidad 200       # otra cantidad (regenera M1 y M2)
```

Genera `M1-crear-lote.sql` (ERP) y `M2-servicios-simulador.json` (simulador). Es determinista: la misma cantidad y semilla producen siempre lo mismo.

### Paso 2. Simular la carga (no guarda nada)

```bash
node M3-cargar-simulador.mjs --simular
```

Ejecuta M1 en el ERP y lo deshace al final (ROLLBACK); no toca el simulador. Debe terminar sin errores y mostrar el resumen por categoría y los registros relacionados (uno por contrato).

### Paso 3. Cargar el lote completo (ERP y simulador)

Antes, cree en el panel del simulador (pestaña de OLT) las OLT SIM-OLT-02 y SIM-OLT-03 si no existen; M3 se detiene con un aviso, sin tocar el ERP, si falta alguna. Luego:

```bash
node M3-cargar-simulador.mjs            # ERP (M1) y después simulador (M2)
node M3-cargar-simulador.mjs --estado   # cuadre: lote en el ERP y en el simulador, por categoría y estado
```

En el ERP es una sola transacción: o entra todo o no entra nada. Por cada contrato crea: cliente, contrato INSTALLED, ítem del plan, instalación, servicio técnico GPON con su sub-servicio INTERNET y su MAC, acta inicial, ubicación SERVICIO del almacén, OT de instalación COMPLETADO, puerto NAP asignado (queda OCCUPIED), ciclo de facturación, facturas con su entrega, recibos y pagos, suscripción del motor de mora, y según la categoría preaviso, promesa, ventana de suspensión, bitácora del corte o congelamiento SAC con su ticket. También crea las OLT SIM-OLT-02 y SIM-OLT-03 y los planes de velocidad si faltan.

Es repetible: si el lote ya está en el ERP lo omite, y en el simulador solo agrega lo que falte. Si el ERP tiene una cantidad distinta de contratos PMORA a la de `M2-servicios-simulador.json`, se detiene y pide borrar con M7. Opciones: `--solo-erp`, `--solo-simulador`, `--tenant <slug>`.

Cada servicio del simulador queda con el mismo SN, OLT, PON, IP e id `svc_...` que el servicio técnico del ERP. Los contratos SUSPENDIDO_* y CONGELADO* nacen `suspended` en el BNG; el resto, `active`. Si el simulador devuelve un id distinto al esperado, M3 lo reporta como error.

Los pasos manuales de antes (`psql ... < M1-crear-lote.sql`) siguen funcionando, pero ya no hacen falta.

### Paso 4. Verificar el punto de partida

```bash
docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy < M4-estado-lote.sql
```

Antes del primer tick, el resultado debe coincidir con la tabla de la sección 2: 35 contratos en el simulador como `suspended` (20 + 5 + 7 + 3) y 115 como `active`.

## 5. Pruebas

### Prueba A. Corte masivo

1. Con el backend corriendo, espere el siguiente tick (hasta 3 minutos con la cadencia actual).
2. Ejecute M4 y `node M3-cargar-simulador.mjs --estado`.

Resultado esperado tras el primer tick, con el lote recién cargado:

| Qué | Esperado |
|---|---|
| Candidatos de corte que ve el tick | 46 (POR_CORTAR 30, PROMESA_INCUMPLIDA 5, SIN_PREAVISO 8, CONGELADO_CON_DEUDA 3), un 30 % del total, por debajo del límite del 100 % y de las 200 acciones; el tick procesa 38 (los 8 SIN_PREAVISO solo reciben el preaviso) |
| Cortados | 35 (POR_CORTAR y PROMESA_INCUMPLIDA): motor SUSPENDED/CUT, servicio técnico SUSPENDED, BNG suspended |
| SIN_PREAVISO | 8 sin cortar; con notificaciones encendidas reciben el preaviso (`preaviso=8/8` en el log) |
| CONGELADO_CON_DEUDA | 3 en SUSPENDED/CUT con `HELD_BY_OTHER`; el BNG no recibe orden (ya estaba suspendido) |
| Sin cambios | AL_DIA_*, EN_GRACIA, PROMESA_VIGENTE, CONGELADO |
| Servicios suspended en el simulador | 35 + 35 = 70 (activos: 80) |

Cada corte debe verse además en la bitácora (`subscription_lifecycle_events`, sección 3 de M4) y en el simulador (el panel se actualiza solo; el servicio aparece en estado suspended).

### Prueba B. Reconexión masiva

```bash
# Pagar las 20 + 5 suspendidas de origen y saltar la espera de 48 h
docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v categoria=SUSPENDIDO_MORA -v antiguo=si < M6-pagar-lote.sql
docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v categoria=SUSPENDIDO_PARCIAL -v antiguo=si < M6-pagar-lote.sql
```

Con `-v limite=N` se paga solo a los N primeros de la categoría (para reconexiones escalonadas). Con `simular=1` solo muestra qué pagaría.

Esperado en el siguiente tick (o en el barrido de reevaluación, cada minuto): los 25 pasan a ACTIVE/FULL, el servicio técnico a ACTIVE y el BNG a active. Sin `antiguo=si`, el motor espera 48 horas tras el recibo antes de reconectar (es una compuerta del motor, no un fallo).

Para reconectar los que el tick cortó en la Prueba A, pague POR_CORTAR y PROMESA_INCUMPLIDA con el mismo comando.

No pague CONGELADO ni CONGELADO_CON_DEUDA para este caso: el congelamiento es dueño de la suspensión y el motor no debe reconectarlos por pago. Verificar que no lo haga es parte de la prueba; si se reconectan, es un hallazgo.

### Prueba C. Avance del tiempo (los contratos en gracia y con promesa)

```bash
# Adelantar 3 días a los que están en gracia
docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v dias=3 -v categoria=EN_GRACIA < M5-adelantar-tiempo-lote.sql
# Adelantar 10 días a los que tienen promesa vigente (la promesa también se corre)
docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v dias=10 -v categoria=PROMESA_VIGENTE < M5-adelantar-tiempo-lote.sql
```

M5 corre hacia atrás el vencimiento de las facturas abiertas, las fechas de la suscripción, la fecha prometida de las promesas PENDING y agrega un preaviso para el nuevo vencimiento si el contrato ya tenía uno (la tabla de notificaciones no permite editar filas). Luego pide la reevaluación. Con `simular=1` no guarda nada. Sin `categoria` toca todas las del lote con factura abierta; no toca suspendidos, congelados ni facturas pagadas.

Esperado: EN_GRACIA pasa a IN_GRACE y se corta cuando llega su momento (00:00 de la fecha de corte); PROMESA_VIGENTE se corta a las 00:00 del día siguiente a la fecha prometida, ya vencida. Todo corte cae el día que caiga, sin correr a día hábil.

### Prueba D. Ciclo completo

1. Cortar (Prueba A).
2. Pagar lo cortado (Prueba B) y comprobar que todo vuelve a ACTIVE en el motor y active en el BNG.
3. Una factura pagada no se puede volver a vencer con M5. Para repetir el ciclo borre el lote (sección 7), vuelva a cargarlo (pasos 3 y 4) y empiece de nuevo.

## 6. Cómo verificar

| Qué ver | Cómo |
|---|---|
| Estado del motor por categoría, sincronía con la red, errores | `M4-estado-lote.sql` (agrega `-v categoria=X` para el detalle contrato por contrato) |
| Cuadre ERP contra BNG | `node M3-cargar-simulador.mjs --estado` y comparar con M4: cada contrato con motor SUSPENDED/CUT debe estar suspended en el simulador |
| Un contrato en particular | `C-estado-contrato.sql -v contrato=PMORA-0001` (script existente) |
| Qué recibió el BNG | Panel del simulador (`http://127.0.0.1:8090/panel/`), servicios y eventos en tiempo real |
| Por qué no cortó o no reconectó | Sección 5 de M4 (sin sincronizar o con error) y la guía general `disenos/guias/2026-11-23-guia-pruebas-corte-reconexion-mora.md` (Parte 4, Caso 9 para HELD_BY_OTHER) |

Si un contrato del lote queda con el ERP y el simulador en desacuerdo, es un hallazgo a analizar: no se corrige el ERP para adaptarlo al simulador.

## 7. Limpieza y reinicio

```bash
# ERP y simulador: simulación y luego borrado real (el vaciado muestra qué borraría)
bash M7-borrar-lote.sh
bash M7-borrar-lote.sh SI
bash M7-borrar-lote.sh SI OLTS      # además elimina SIM-OLT-02 y SIM-OLT-03 si ya no tienen servicios
# Solo el simulador (si el ERP ya se limpió)
node M3-cargar-simulador.mjs --borrar
```

M7 hace cuatro fases en este orden: borra los servicios técnicos del lote, ejecuta el vaciado de contratos existente (`disenos/activos/2026-12-03-vaciado-contratos-prueba.sql`) con los 150 números, borra los clientes, planes y OLT del lote, y por último elimina del simulador los servicios cuyo contrato empieza por `PMORA-` (el simulador debe estar levantado). Si cargó otra cantidad, use `CANTIDAD=200 bash M7-borrar-lote.sh SI`. No toca datos que no sean del lote.

## 8. Alcance y limitaciones

- Los pagos de M6 se registran directo en las tablas (recibo, pago y factura PAID): no pasan por caja ni por pasarela. Sirven para probar el motor, no la conciliación.
- No se crean filas de IPAM, asignaciones a órdenes de trabajo ni credenciales de portal: no hacen falta para cortar y reconectar.
- La facturación nativa seguirá emitiendo la factura siguiente según `billing_schedules.next_issue_on` (aproximadamente 4 días después de la carga). Por eso las pruebas de corte y reconexión conviene hacerlas el mismo día de la carga o en los días siguientes; después, vuelva a crear el lote.
- El motor corta a las 00:00 (hora de Bogotá) del día de corte. Los contratos que aún no cumplen esa hora solo se cortan al adelantar el tiempo (M5).
- Las pruebas de los scripts se hicieron con simulación (ROLLBACK) sobre la base de desarrollo; el comportamiento real del tick y del BNG se confirma al ejecutar la Prueba A.

## 9. Si el corte o la reconexión falla

- `NO_BNG_IDENTITY` / "El servicio técnico no tiene un sub-servicio INTERNET": al servicio técnico le falta su sub-servicio INTERNET (la identidad de red que usa el motor). M1 lo crea; si cargó el lote con una versión anterior de M1, ejecute `M1b-subservicios.sql` (idempotente).
- Un corte o reconexión que falla de forma definitiva queda en `network_sync_status = FAILED` y el motor no lo reintenta solo (solo genera la alerta `LIFECYCLE.CUT_FAILED`). Corrija la causa y ejecute `M8-reintentar-fallidos.sql` (`-v categoria=X` opcional): hace lo mismo que el endpoint `retry-network`, para todo el lote.

## 10. Fallas masivas (módulo mass-events): relación por MAC

El detector de caídas no cruza el BNG con el ERP por `bngServiceId`, sino por la MAC: el `active` del BNG (y del simulador) devuelve solo la MAC de cada servicio, y el ERP la busca en `ges_service_link_state`, que se arma desde `technical_services.mac` más OLT, frame, slot y port. Un servicio técnico GPON sin MAC no existe para el detector.

- M1 ya guarda en cada servicio técnico del lote la MAC que entrega el simulador, además de frame/slot/port.
- Para servicios que no son del lote (o un lote cargado antes de este cambio): `node M10-vincular-mac-simulador.mjs` muestra lo que haría y `--aplicar` lo guarda. No pisa una MAC ya guardada; completa frame/slot/port desde `oltPath`.
- El primer ciclo del detector después de asociar los servicios toma el estado que ve como línea base: una OLT que ya estaba caída en ese momento no cuenta como caída nueva. Para probar la detección, restaure la falla (`POST /__sim/incidentes/restaurar`), deje pasar un ciclo (5 min) y vuelva a provocarla (`/incidentes/olt-caida` o `/incidentes/pon-caido`). Se necesitan al menos 3 caídas nuevas en un ciclo y que persistan (unos 2 ciclos).
- Con `MASS_EVENT_DETECTOR_SHADOW=true` el detector crea candidatos en modo sombra, no eventos operativos.
- Los servicios suspendidos por mora o congelamiento quedan como esperados apagados (`EXPECTED_OFF`) y no cuentan como caída.
- No se crean cajas NAP ni puertos NAP para el lote: la detección por NAP no está disponible con estos datos (OLT y PON sí).
