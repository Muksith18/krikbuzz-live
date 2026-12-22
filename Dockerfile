# Krikbuzz Live: one image serving the SPA, /api and /ws.
# Multi-arch (built natively on the arm64 EC2 host).

FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile
COPY shared shared
COPY server server
COPY web web
RUN pnpm --filter @krikbuzz/web build \
 && pnpm --filter @krikbuzz/server build \
 && pnpm --filter @krikbuzz/server deploy --prod --legacy /out \
 && cp -r server/dist /out/dist \
 && cp -r web/dist /out/web

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=8080 \
    WEB_DIST=/app/web
WORKDIR /app
COPY --from=build /out /app
USER node
EXPOSE 8080
# Container health = readiness (DB reachable, event loop healthy).
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--max-old-space-size=384", "--enable-source-maps", "dist/index.js"]
