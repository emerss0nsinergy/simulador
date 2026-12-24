// El BNG responde `Content-Type: application/json` sin charset [VIVO]; `res.json` y `res.set` de Express lo agregan,
// por eso la cabecera se escribe directo en la respuesta de Node.
export function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Length', data.length);
  res.end(data);
}
