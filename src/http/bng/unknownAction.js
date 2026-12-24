// [VIVO] Catalogo que el BNG devuelve en 400 ante una accion desconocida (texto del router, sin cambios).
export const UNKNOWN_ACTION_BODY = {
  error: "Unknown action",
  actions: {
  "list": "/api?action=list[&network=10.110.0.0/21]",
  "search": "/api?action=search&q=keyword",
  "get": "/api?action=get&mac=AA:BB:CC:DD:EE:FF",
  "add": "/api?action=add&mac=AA:BB:CC:DD:EE:FF&ip=10.110.0.2[&hostname=name][&comment=text]",
  "delete": "/api?action=delete&mac=AA:BB:CC:DD:EE:FF",
  "networks": "/api?action=networks",
  "reload": "/api?action=reload",
  "status": "/api?action=status",
  "firewall": "/api?action=firewall[&network=10.110.0.0/21]",
  "firewall-full": "/api?action=firewall-full",
  "protect-list": "/api?action=protect-list",
  "protect-add": "/api?action=protect-add&network=10.0.0.0/24[&comment=text]",
  "protect-delete": "/api?action=protect-delete&network=10.0.0.0/24",
  },
};
