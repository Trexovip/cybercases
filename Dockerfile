# Cyber Case Desk: one image with the API and the built React app.
# Build:  docker build -t cyber-case-desk .
FROM node:22-alpine AS client
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

FROM node:22-alpine
WORKDIR /app/server
ENV NODE_ENV=production PORT=4000 UPLOAD_DIR=/app/server/uploads
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY --from=client /app/client/dist /app/client/dist
COPY docker-start.sh /app/docker-start.sh
RUN sed -i "s/\r$//" /app/docker-start.sh && chmod +x /app/docker-start.sh && mkdir -p /app/server/uploads && chown -R node:node /app/server/uploads
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1
CMD ["sh", "/app/docker-start.sh"]
