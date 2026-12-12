-- M4. Estado del lote PMORA (solo lectura): que hizo el motor con cada categoria.
-- Uso: docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy < M4-estado-lote.sql
-- Opcional: -v categoria=SUSPENDIDO_MORA  agrega el detalle contrato por contrato de esa categoria.

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false);

\echo
\echo '== 1. Por categoria: estado del motor, red deseada y sincronizacion con el BNG =='
SELECT split_part(c.observations, '|', 2) AS categoria,
       s.lifecycle_status                 AS estado_motor,
       s.network_desired_state            AS red_deseada,
       s.network_sync_status              AS sincronia,
       coalesce(s.network_error_code, '-') AS error_red,
       count(*)                           AS contratos
  FROM contracts c
  JOIN service_subscriptions s ON s.contract_id = c.id
 WHERE c."contractNumber" LIKE 'PMORA-%'
 GROUP BY 1, 2, 3, 4, 5
 ORDER BY 1, 2, 3, 4;

\echo
\echo '== 2. Servicio tecnico (lo que el ERP cree que hay en la red) =='
SELECT split_part(c.observations, '|', 2) AS categoria,
       ts.status                          AS servicio_tecnico,
       count(*)                           AS contratos
  FROM contracts c
  JOIN technical_services ts ON ts."contractRef" = c.id::text
 WHERE c."contractNumber" LIKE 'PMORA-%'
 GROUP BY 1, 2 ORDER BY 1, 2;

\echo
\echo '== 3. Cortes y reconexiones del motor sobre el lote (bitacora legal) =='
SELECT e.trigger, e.network_action AS accion_red, e.network_action_result AS resultado, count(*) AS eventos,
       count(DISTINCT e.contract_id) AS contratos, max(e.created_at) AS ultimo
  FROM subscription_lifecycle_events e
  JOIN contracts c ON c.id = e.contract_id
 WHERE c."contractNumber" LIKE 'PMORA-%'
   AND e.created_at > now() - interval '1 day'
 GROUP BY 1, 2, 3 ORDER BY ultimo DESC;

\echo
\echo '== 4. Por OLT: contratos y servicios hoy suspendidos en el ERP =='
SELECT o.name AS olt,
       count(*) AS contratos,
       count(*) FILTER (WHERE ts.status = 'SUSPENDED') AS suspendidos,
       count(*) FILTER (WHERE ts.status = 'ACTIVE')    AS activos
  FROM contracts c
  JOIN technical_services ts ON ts."contractRef" = c.id::text
  JOIN olts o ON o.id = ts."oltId"
 WHERE c."contractNumber" LIKE 'PMORA-%'
 GROUP BY 1 ORDER BY 1;

\echo
\echo '== 5. Contratos del lote con la red sin confirmar o con error (revisar uno por uno) =='
SELECT c."contractNumber" AS contrato, split_part(c.observations, '|', 2) AS categoria, s.lifecycle_status AS estado_motor,
       s.network_desired_state AS red_deseada, s.network_sync_status AS sincronia, s.network_error_code AS codigo, left(s.network_error, 90) AS detalle
  FROM contracts c
  JOIN service_subscriptions s ON s.contract_id = c.id
 WHERE c."contractNumber" LIKE 'PMORA-%'
   AND (s.network_sync_status <> 'SYNCED' OR s.network_error_code IS NOT NULL)
 ORDER BY c."contractNumber" LIMIT 60;

\if :{?categoria}
\echo
\echo '== 6. Detalle de la categoria pedida =='
SELECT c."contractNumber" AS contrato, s.lifecycle_status AS estado_motor, s.due_date, s.scheduled_cut_at AT TIME ZONE 'America/Bogota' AS corte_programado,
       s.network_desired_state AS red, s.network_sync_status AS sincronia, ts.status AS serv_tecnico,
       (SELECT coalesce(sum(i.balance), 0) FROM bill_invoice i WHERE i.contract_id = c.id AND i.status IN ('PENDING','PARTIAL','OVERDUE')) AS saldo
  FROM contracts c
  JOIN service_subscriptions s ON s.contract_id = c.id
  JOIN technical_services ts ON ts."contractRef" = c.id::text
 WHERE c."contractNumber" LIKE 'PMORA-%' AND split_part(c.observations, '|', 2) = :'categoria'
 ORDER BY c."contractNumber";
\endif
