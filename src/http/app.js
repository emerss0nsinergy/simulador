import { fileURLToPath } from 'node:url';
import express from 'express';
import { auth, errorHandler, pause, requestLog } from './middleware.js';
import { control } from './control/index.js';
import { bng } from './bng/router.js';

/** Arma la aplicacion: el panel estatico, la API de control `/__sim` y la API que imita al BNG. */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // El panel es estatico y publico (no expone datos); sus llamadas a /__sim si llevan la llave.
  app.use('/panel', express.static(fileURLToPath(new URL('../../public', import.meta.url))));
  app.get('/', (_req, res) => res.redirect('/panel/'));
  app.use(pause, requestLog, auth);
  app.use('/__sim', control);
  app.use(bng);
  app.use(errorHandler);
  return app;
}
