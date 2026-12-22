# API, background jobs, spreadsheet tools and backups. Build from the project folder: docker compose build api
FROM node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip postgresql-client ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY integrations/spreadsheets/requirements.txt /tmp/requirements.txt
RUN pip3 install --no-cache-dir --break-system-packages -r /tmp/requirements.txt
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace @campus-connect/backend --include-workspace-root
COPY prisma.config.ts ./
COPY database database
COPY integrations integrations
COPY backend backend
RUN npx prisma generate
RUN mkdir -p /data/storage /data/backups && chown -R node:node /data
ENV NODE_ENV=production STORAGE_DIR=/data/storage BACKUP_DIR=/data/backups PORT=4000
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s CMD node -e "fetch('http://localhost:4000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Applies new migrations and adds missing starting data, then starts. Neither step removes or overwrites anything.
CMD ["sh", "-c", "node --import tsx database/migrate.ts && node --import tsx database/seed/seed.ts && exec node --import tsx backend/src/production.ts"]
