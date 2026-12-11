-- Export de SOLO LECTURA de ISP-365 para sembrar el simulador. Un unico SELECT: sin escritura ni DDL.
-- Sin nombres ni documentos de clientes: solo numero de contrato, seriales, plan y datos de ubicacion de red.
--
-- Uso con psql (guarde el archivo en simulador-bng/datos/, que esta fuera del repositorio):
--   \copy (<esta consulta sin el ; final>) TO 'datos/isp365.csv' WITH (FORMAT csv, HEADER true)
-- Luego:  POST /__sim/sembrar  {"origen":"export","archivo":"datos/isp365.csv","perfil":"migracion-mixta","semilla":1}
--
-- Mismas tablas y criterios que el lector de la migracion (SQL_SERIALS / SQL_FOOTPRINT): equipos gastados con
-- cantidad_gastada > 0 y contratos no anulados. Los contratos sin serial no se exportan.

SELECT fcs.id::text                          AS contrato_id,
       fcs.consecutivo_contrato              AS contrato_numero,
       ged.nombre                            AS estado,
       inst.serial                           AS serial,
       inst.serial_gpon                      AS serial_gpon,
       ii.ont_fsp                            AS ont_fsp,
       ii.olt_onu_id                         AS olt_onu_id,
       ii.op_olt_id                          AS op_olt_id,
       pl.nombre                             AS plan
  FROM fact_contrato_servicio fcs
  LEFT JOIN gen_estado_documento ged ON ged.id = fcs.gen_estado_documento_id
  JOIN fact_contrato_servicio_material_gastado mg
    ON mg.fact_contrato_servicio_id = fcs.id AND COALESCE(mg.cantidad_gastada, 0) > 0
  JOIN inv_producto_instancia inst ON inst.id = mg.inv_producto_instancia_id
  LEFT JOIN LATERAL (
        SELECT i.ont_fsp, i.olt_onu_id, i.op_olt_id
          FROM fact_contrato_servicio_informacion_instalacion i
         WHERE i.fact_contrato_servicio_id = fcs.id
         LIMIT 1
       ) ii ON true
  LEFT JOIN LATERAL (
        SELECT ip.nombre
          FROM fact_detalle_contrato_servicio d
          JOIN inv_producto ip ON ip.id = d.inv_producto_id
         WHERE d.fact_contrato_servicio_id = fcs.id
           AND COALESCE(ip.es_plan_internet, false)
           AND COALESCE(d.activo, true)
         LIMIT 1
       ) pl ON true
 WHERE COALESCE(fcs.anulado, false) = false
   AND (NULLIF(TRIM(inst.serial), '') IS NOT NULL OR NULLIF(TRIM(inst.serial_gpon), '') IS NOT NULL)
 ORDER BY fcs.id;
