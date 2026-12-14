# syntax=docker/dockerfile:1
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS dependencies
COPY --link package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

FROM dependencies AS source
COPY --link tsconfig.json next.config.ts postcss.config.mjs ./
COPY --link src ./src
COPY --link scripts ./scripts

FROM source AS web-build
COPY --link public ./public
RUN --network=none RWABIT_STANDALONE=1 npm run build

FROM source AS worker-build
RUN --network=none ./node_modules/.bin/esbuild scripts/worker.ts scripts/db.ts scripts/tradfi-check.ts \
    --bundle --platform=node --target=node24 --format=cjs --out-extension:.js=.cjs --outdir=/out

FROM base AS runtime
ENV NODE_ENV=production
USER node

FROM runtime AS worker
COPY --link --from=worker-build /out/ ./
CMD ["node", "worker.cjs"]

FROM runtime AS web
ENV HOSTNAME=0.0.0.0 PORT=3000
COPY --link --from=web-build /app/.next/standalone/ ./
COPY --link --from=web-build /app/.next/static/ ./.next/static/
COPY --link --from=web-build /app/public/ ./public/
EXPOSE 3000
CMD ["node", "server.js"]
