# The image of Odin's server (docs/deployment.md). Node and pnpm are the
# versions in mise.toml, which a test holds them to.
FROM node:24.24.0-trixie-slim AS build
WORKDIR /src
RUN npm install --global pnpm@12.8.1
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @odin/odin run build
RUN pnpm --filter @odin/odin deploy --prod --ignore-scripts --legacy /out

FROM node:24.24.0-trixie-slim
# As process 1 the server could miss a signal, or take seconds to act on one, so tini is.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends tini \
  && rm -r /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /src/apps/odin/src ./src
COPY --from=build /src/apps/odin/dist ./dist
ENV NODE_ENV=production ODIN_BIND=0.0.0.0 ODIN_PORT=3000
# The configuration file and everything Odin keeps are here.
RUN install --directory --owner=node --group=node /data
WORKDIR /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --start-period=60s --start-interval=2s --timeout=10s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.ODIN_PORT}/health`).then((answer) => process.exit(answer.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["tini", "--"]
CMD ["node", "/app/src/serve.ts"]
