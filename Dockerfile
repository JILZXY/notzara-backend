# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
WORKDIR /app
RUN apk add --no-cache libc6-compat \
  && addgroup -g 1001 -S notzara \
  && adduser -u 1001 -S notzara -G notzara

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM base AS builder
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate \
  && npm run build \
  && npm run build:worker

FROM builder AS tester
RUN chown notzara:notzara /app \
  && chown -R notzara:notzara /app/src /app/tests /app/.next /app/dist /app/prisma
USER notzara

FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000

COPY --from=prod-deps --chown=notzara:notzara /app/node_modules ./node_modules
COPY --from=builder --chown=notzara:notzara /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder --chown=notzara:notzara /app/.next/standalone ./
COPY --from=builder --chown=notzara:notzara /app/.next/static ./.next/static
COPY --from=builder --chown=notzara:notzara /app/dist ./dist
COPY --from=builder --chown=notzara:notzara /app/prisma ./prisma
COPY --from=builder --chown=notzara:notzara /app/tests ./tests
COPY --from=builder --chown=notzara:notzara /app/openapi.yaml ./openapi.yaml
COPY --from=builder --chown=notzara:notzara /app/package.json ./package.json

USER notzara
EXPOSE 3000

CMD ["node", "server.js"]
