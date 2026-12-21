#!/usr/bin/env bash
# M7. Borra el lote PMORA del ERP (solo desarrollo): servicios tecnicos, contratos y todo lo que cuelga de ellos, clientes y planes del lote.
# Tambien borra del simulador los servicios del lote (fase 4, via M3 --borrar; el simulador debe estar levantado).
#   Simulacion (no borra nada):   bash M7-borrar-lote.sh
#   Borrado real:                 bash M7-borrar-lote.sh SI
#   Tambien las OLT SIM-OLT-02/03: bash M7-borrar-lote.sh SI OLTS
#   Otra cantidad de contratos:   CANTIDAD=150 bash M7-borrar-lote.sh SI
set -euo pipefail
cd "$(dirname "$0")"

CANTIDAD="${CANTIDAD:-150}"
LISTA="$(seq -f 'PMORA-%04g' 1 "$CANTIDAD" | paste -sd,)"
PSQL=(docker exec -i erpsinergy-backend-postgres psql -U erp_user -d erp_sinergy -v ON_ERROR_STOP=1)

confirmar=()
if [ "${1:-}" = "SI" ]; then confirmar=(-v confirmar=SI); fi
olts=()
if [ "${2:-}" = "OLTS" ]; then olts=(-v olts=si); fi

echo "== Fase 1: servicios tecnicos del lote =="
"${PSQL[@]}" -v fase=antes "${confirmar[@]}" < M7-residuos-lote.sql

echo "== Fase 2: contratos del lote y todo lo que cuelga de ellos =="
"${PSQL[@]}" -v "contratos=$LISTA" "${confirmar[@]}" < ../../disenos/activos/2026-12-03-vaciado-contratos-prueba.sql | tail -32

echo "== Fase 3: clientes, planes y OLT del lote =="
"${PSQL[@]}" -v fase=despues "${olts[@]}" "${confirmar[@]}" < M7-residuos-lote.sql

echo "== Fase 4: servicios del lote y su historial en el simulador =="
SIMDB=(docker exec -i simbng-postgres psql -U simbng -d simbng -v ON_ERROR_STOP=1 -tA)
IDS="$("${SIMDB[@]}" -c "SELECT coalesce(string_agg(id, ','), '') FROM services WHERE contract ~ '^PMORA-'")"
EVENTOS="$("${SIMDB[@]}" -c "SELECT count(*) FROM service_events WHERE service_id = ANY(string_to_array('$IDS', ','))")"
if [ "${1:-}" = "SI" ]; then
  node M3-cargar-simulador.mjs --borrar
  BORRADOS="$("${SIMDB[@]}" -c "WITH d AS (DELETE FROM service_events WHERE service_id = ANY(string_to_array('$IDS', ',')) RETURNING 1) SELECT count(*) FROM d")"
  echo "Eventos de historial del lote eliminados del simulador: $BORRADOS"
else
  echo "(simulacion) $(node M3-cargar-simulador.mjs --estado | grep -m1 '^Simulador'); eventos de historial a borrar: $EVENTOS"
fi
