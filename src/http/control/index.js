import express, { Router } from 'express';
import { notify } from '../../infrastructure/events.js';
import { escenario } from './escenario.js';
import { servicios } from './servicios.js';
import { catalogo } from './catalogo.js';
import { redes } from './redes.js';
import { incidentes } from './incidentes.js';
import { instantaneas } from './instantaneas.js';

/** API de control del simulador (no existe en el BNG real), montada en /__sim. */
export const control = Router();
control.use(express.json());

// Todo cambio hecho desde el panel o por curl tambien se avisa a los paneles abiertos.
control.use((req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => res.statusCode < 400 && notify('control', { mutante: true }));
  next();
});

control.use(escenario, servicios, catalogo, redes, incidentes, instantaneas);
