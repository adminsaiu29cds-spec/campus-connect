# The website. Build from the project folder: docker compose build web
FROM node:22-trixie-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace @campus-connect/frontend --include-workspace-root
COPY frontend frontend
# Where the website finds the API inside Docker. It is fixed at build time.
ARG API_URL=http://api:4000
ENV API_URL=$API_URL NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN npm run build --workspace @campus-connect/frontend && chown -R node:node frontend/.next
USER node
EXPOSE 3000
CMD ["npm", "run", "start", "--workspace", "@campus-connect/frontend"]
