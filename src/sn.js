// Copia deliberada de erpSinergy-backend/.../gpon-sn.util.ts para no acoplar el simulador al backend.

/** 16 hex en mayusculas, o `null` si el texto no es un serial GPON valido (acepta vendor ASCII + 8 hex). */
export function normalizeGponSn(raw) {
  const cleaned = String(raw ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
  if (/^[0-9A-F]{16}$/.test(cleaned)) return cleaned;
  const m = /^([A-Z]{4})([0-9A-F]{8})$/.exec(cleaned);
  if (!m) return null;
  const vendorHex = m[1]
    .split('')
    .map((ch) => ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
    .join('');
  return `${vendorHex}${m[2]}`;
}

export function canonicalGponSn(raw) {
  const text = String(raw ?? '').trim();
  return text ? (normalizeGponSn(text) ?? text.toUpperCase()) : '';
}
