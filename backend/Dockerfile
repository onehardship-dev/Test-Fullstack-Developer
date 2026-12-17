FROM node:20-bookworm-slim

WORKDIR /app/backend

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ curl \
  && rm -rf /var/lib/apt/lists/*

COPY backend/package*.json ./
RUN npm ci

COPY backend/tsconfig.json backend/vitest.config.ts ./
COPY backend/src ./src
COPY backend/tests ./tests
COPY data /app/data

RUN npm run build && mkdir -p /app/backend/storage

ENV PORT=4000
ENV HOST=0.0.0.0
ENV DB_PATH=/app/backend/storage/gofind.sqlite

EXPOSE 4000

CMD ["node", "dist/index.js"]
