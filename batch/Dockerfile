FROM node:26-slim AS base

FROM base AS builder
WORKDIR /app

COPY package*.json .npmrc ./
COPY core ./core/
COPY web ./web/
COPY batch ./batch/
COPY lambda ./lambda/

RUN npm install --prefer-offline --no-audit
RUN npm run build --workspace=@nagiyu/quick-clip-core
RUN npm run build --workspace=@nagiyu/quick-clip-batch

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/core/package*.json ./core/
COPY --from=builder /app/core/dist ./core/dist
COPY --from=builder /app/batch/package*.json ./batch/
COPY --from=builder /app/batch/dist ./batch/dist

CMD ["node", "batch/dist/src/index.js"]
