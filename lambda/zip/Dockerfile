FROM node:26-slim AS base

FROM base AS builder
WORKDIR /app

COPY package*.json .npmrc ./
COPY core ./core/
COPY web ./web/
COPY batch ./batch/
COPY lambda ./lambda/

RUN npm ci
RUN npm run build --workspace=@nagiyu/quick-clip-lambda-zip

FROM public.ecr.aws/lambda/nodejs:26 AS runner
WORKDIR ${LAMBDA_TASK_ROOT}

ENV NODE_ENV=production

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/lambda/zip/package*.json ./lambda/zip/
COPY --from=builder /app/lambda/zip/dist ./lambda/zip/dist

CMD ["lambda/zip/dist/src/handler.handler"]
