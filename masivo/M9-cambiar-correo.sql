-- M9. Cambia el correo de todos los clientes y contratos del lote PMORA por una direccion real de pruebas, para que
-- los correos del motor (preavisos, facturas) lleguen a una bandeja que usted controla.
-- Uso: docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v correo=direccion@dominio < M9-cambiar-correo.sql
-- Actualiza: clients.email, contracts.emailServicio y invoice_deliveries.recipient de las facturas del lote.
-- No actualiza notification_dispatches.target: esa tabla es append-only; los avisos ya enviados conservan su destino y los
-- nuevos usan el correo del cliente. Todos los contratos comparten la misma direccion: el motor enviara un correo por contrato.

\set ON_ERROR_STOP on
\if :{?correo}
\else
  \echo 'Falta el correo: agregue -v correo=direccion@dominio'
  \quit
\endif
SELECT (:'correo' ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') AS correo_valido \gset
\if :correo_valido
\else
  \echo 'El correo no tiene formato valido.'
  \quit
\endif

BEGIN;
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

UPDATE clients cl SET email = :'correo'
 WHERE cl."idNumber" LIKE '99%' AND EXISTS (SELECT 1 FROM contracts c WHERE c."clientId" = cl.id AND c."contractNumber" LIKE 'PMORA-%');

UPDATE contracts SET "emailServicio" = :'correo' WHERE "contractNumber" LIKE 'PMORA-%';

UPDATE invoice_deliveries d SET recipient = :'correo'
  FROM bill_invoice i JOIN contracts c ON c.id = i.contract_id
 WHERE d.invoice_id = i.id AND c."contractNumber" LIKE 'PMORA-%';

SELECT (SELECT count(*) FROM clients cl WHERE cl.email = :'correo' AND cl."idNumber" LIKE '99%') AS clientes,
       (SELECT count(*) FROM contracts WHERE "contractNumber" LIKE 'PMORA-%' AND "emailServicio" = :'correo') AS contratos,
       (SELECT count(*) FROM invoice_deliveries d JOIN bill_invoice i ON i.id = d.invoice_id JOIN contracts c ON c.id = i.contract_id
         WHERE c."contractNumber" LIKE 'PMORA-%' AND d.recipient = :'correo') AS entregas;
COMMIT;
