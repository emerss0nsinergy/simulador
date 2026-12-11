import { deflateSync } from 'node:zlib';

// Grafica de trafico en PNG sin dependencias: area rellena por serie sobre una cuadricula, sin texto.

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function encodePng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride); // filtro 0 al inicio de cada fila
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

/** `series`: [{ values: (number|null)[], color: '#rrggbb' }]. Devuelve un Buffer PNG de 897x322, el tamano del BNG real. */
export function renderChart(series, { width = 897, height = 322 } = {}) {
  const rgb = Buffer.alloc(width * height * 3, 255);
  const put = (x, y, [r, g, b], a = 1) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 3;
    rgb[i] = Math.round(rgb[i] * (1 - a) + r * a);
    rgb[i + 1] = Math.round(rgb[i + 1] * (1 - a) + g * a);
    rgb[i + 2] = Math.round(rgb[i + 2] * (1 - a) + b * a);
  };
  const L = 48, R = 16, T = 16, B = 28;
  const plotW = width - L - R;
  const plotH = height - T - B;
  const max = Math.max(1, ...series.flatMap((s) => s.values.map((v) => v ?? 0))) * 1.15;

  for (let g = 0; g <= 4; g++) for (let x = L; x < L + plotW; x++) put(x, T + Math.round((plotH * g) / 4), [214, 214, 220]);
  for (let g = 0; g <= 6; g++) for (let y = T; y <= T + plotH; y++) put(L + Math.round((plotW * g) / 6), y, [232, 232, 236]);

  for (const s of series) {
    const color = hex(s.color);
    const n = s.values.length;
    for (let x = 0; x < plotW; x++) {
      const v = s.values[Math.min(n - 1, Math.floor((x / plotW) * n))];
      if (v == null) continue;
      const top = T + plotH - Math.round((Math.min(v, max) / max) * plotH);
      for (let y = top; y < T + plotH; y++) put(L + x, y, color, 0.28);
      put(L + x, top, color);
      put(L + x, top + 1, color);
    }
  }
  for (let x = L; x <= L + plotW; x++) put(x, T + plotH, [60, 60, 67]);
  for (let y = T; y <= T + plotH; y++) put(L, y, [60, 60, 67]);
  return encodePng(width, height, rgb);
}
