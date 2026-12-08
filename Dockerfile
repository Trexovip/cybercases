# Cyber Case Desk: one container with the app, the built React screens and its own PostgreSQL.
# Nothing else to connect: on first start it creates the database in /data (attach a volume there),
# and the first visit to the web address asks you to create the admin username and password.
# To use an outside database instead, set DATABASE_URL and the built-in one is not started.
FROM node:22-alpine AS client
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

FROM node:22-bookworm-slim
# PostgreSQL 15 from Debian; no default cluster (the start script creates one in /data).
RUN mkdir -p /etc/postgresql-common \
 && echo 'create_main_cluster = false' > /etc/postgresql-common/createcluster.conf \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/server
ENV NODE_ENV=production PORT=4000 DATA_DIR=/data
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY --from=client /app/client/dist /app/client/dist
COPY docker-start.sh /app/docker-start.sh
RUN sed -i "s/\r$//" /app/docker-start.sh && chmod +x /app/docker-start.sh && mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Starts as root only to fix the volume's owner; PostgreSQL and the app run as the "node" user.
CMD ["sh", "/app/docker-start.sh"]
