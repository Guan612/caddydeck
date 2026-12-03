# syntax=docker/dockerfile:1

FROM node:24-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.8.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY tsconfig.json vite.config.ts vitest.config.ts drizzle.config.ts ./
COPY drizzle ./drizzle
COPY public ./public
COPY scripts ./scripts
COPY src ./src

RUN pnpm build
RUN pnpm prune --prod

FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=9659
ENV DATA_DIR=/app/data
ENV CADDY_ADMIN_URL=http://127.0.0.1:2019
ENV ACME_CHALLENGE_UPSTREAM=127.0.0.1:9659

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

RUN mkdir -p /app/data/certs /app/data/acme \
  && chown -R node:node /app/data \
  && chmod 0700 /app/data /app/data/certs /app/data/acme \
  && printf '#!/bin/sh\nexec node /app/dist/prod-server.mjs "$@"\n' > /usr/local/bin/caddydeck \
  && chmod 0755 /usr/local/bin/caddydeck

USER node

EXPOSE 9659

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health >/dev/null 2>&1 || exit 1

CMD ["node", "dist/prod-server.mjs"]
