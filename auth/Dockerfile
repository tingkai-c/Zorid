FROM oven/bun:1.3.11
WORKDIR /app
COPY package.json bun.lock ./
COPY core/package.json core/package.json
COPY web/package.json web/package.json
COPY e2e/package.json e2e/package.json
COPY cli/package.json cli/package.json
COPY desktop/package.json desktop/package.json
COPY mobile/package.json mobile/package.json
COPY auth/package.json auth/package.json
RUN bun install --frozen-lockfile --production --filter @zorid/auth
COPY auth/src auth/src
USER bun
EXPOSE 3001
CMD ["bun", "run", "auth/src/main.ts"]
