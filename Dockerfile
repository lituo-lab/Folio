FROM node:22-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.12.1 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

RUN pnpm install --no-frozen-lockfile

COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts

RUN pnpm build

ENV NODE_ENV=production
ENV FOLIO_HOST=0.0.0.0
ENV FOLIO_PORT=4310
ENV FOLIO_WORKSPACE=/data/workspace
ENV FOLIO_WEB_DIST=/app/apps/web/dist

EXPOSE 4310
VOLUME ["/data/workspace"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.FOLIO_PORT || 4310) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
