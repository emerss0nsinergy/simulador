-- M8. Reintenta la red de los contratos del lote PMORA con error definitivo (network_sync_status = FAILED).
-- Es lo mismo que hace el endpoint POST /subscription-lifecycle/subscriptions/:id/retry-network, pero para todo el lote:
-- pasa FAILED a PENDING_SYNC con reintento inmediato y el tick vuelve a intentar el corte o la reconexion.
-- Uso: docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy [-v categoria=POR_CORTAR] < M8-reintentar-fallidos.sql

\set ON_ERROR_STOP on
\if :{?categoria}
\else
  \set categoria ''
\endif

BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

UPDATE service_subscriptions s
   SET network_sync_status = 'PENDING_SYNC', network_retry_count = 0, network_next_retry_at = now(), alerted_at = NULL
  FROM contracts c
 WHERE c.id = s.contract_id AND c."contractNumber" LIKE 'PMORA-%' AND s.network_sync_status = 'FAILED'
   AND (:'categoria' = '' OR split_part(c.observations, '|', 2) = :'categoria');
COMMIT;
