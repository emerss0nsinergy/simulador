const int = (value, fallback) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

export const config = {
  port: int(process.env.PORT, 8080),
  host: process.env.HOST || '127.0.0.1',
  apiKey: process.env.SIM_API_KEY || '',
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: int(process.env.DB_PORT, 55432),
    user: process.env.DB_USER || 'simbng',
    password: process.env.DB_PASSWORD || 'simbng_local',
    database: process.env.DB_NAME || 'simbng',
  },
};
