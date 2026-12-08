FROM oven/bun:1.3.11 AS build
WORKDIR /src
COPY package.json bun.lock ./
COPY auth/package.json auth/
COPY core/package.json core/
COPY cli/package.json cli/
COPY web/package.json web/
COPY e2e/package.json e2e/
COPY desktop/package.json desktop/
COPY mobile/package.json mobile/
RUN bun install --frozen-lockfile --filter @zorid/web
COPY core/ core/
COPY web/ web/
RUN bun run build:web

FROM caddy:2-alpine
COPY --from=build /src/web/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
