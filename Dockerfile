FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY db ./db
COPY perfiles ./perfiles
COPY public ./public
COPY src ./src

USER node
EXPOSE 8080

# El panel es estatico y no pide llave: sirve de sonda de salud.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/panel/ || exit 1

CMD ["node", "src/index.js"]
