import { config } from './config.js';
import { applySchema, pool } from './infrastructure/db.js';
import { loadConfig } from './infrastructure/repositories/settings.js';
import { ensureDefaults } from './application/catalog.js';
import { startScheduler } from './application/maintenance.js';
import { createApp } from './http/app.js';

// Raiz de composicion: valida la configuracion, prepara la base y levanta el servidor.

if (!config.apiKey) {
  console.error('Falta SIM_API_KEY. Copie .env.example a .env y defina la llave.');
  process.exit(1);
}

try {
  await applySchema();
} catch (err) {
  console.error(`No se pudo conectar a la base del simulador (${config.db.host}:${config.db.port}): ${err.message}`);
  console.error('Levantela con: docker compose up -d');
  process.exit(1);
}
await loadConfig();
await ensureDefaults();
startScheduler();

const server = createApp().listen(config.port, config.host, () => {
  console.log(`Simulador BNG escuchando en http://${config.host}:${config.port} (BD ${config.db.host}:${config.db.port}/${config.db.database})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => pool.end().finally(() => process.exit(0)));
    server.closeAllConnections(); // los paneles abiertos mantienen un flujo SSE que impediria cerrar
  });
}
