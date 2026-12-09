# Northshore Plant 2 perimeter proof of concept.
# Everything the service needs is installed at build time: at run time the
# container only talks to the sandbox host (SANDBOX_URL / INCIDENT_SINK_URL).
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY config ./config
COPY src ./src

USER node
ENV PORT=8080
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1

CMD ["node", "src/main.js"]
