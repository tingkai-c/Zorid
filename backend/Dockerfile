FROM golang:1.25-bookworm AS api
WORKDIR /src
ENV GOWORK=off CGO_ENABLED=0
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN go build -trimpath -o /out/zoridd .

FROM oven/bun:1.3.11 AS document
WORKDIR /src
COPY package.json bun.lock ./
COPY auth/package.json auth/
COPY cli/package.json cli/
COPY core/package.json core/
COPY desktop/package.json desktop/
COPY e2e/package.json e2e/
COPY mobile/package.json mobile/
COPY web/package.json web/
RUN bun install --frozen-lockfile --filter @zorid/cli --filter @zorid/core
COPY cli/document.ts cli/
COPY core/src/ core/src/
RUN bun build --target=bun cli/document.ts --outfile=/out/document.js

FROM oven/bun:1.3.11
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates poppler-utils \
    && rm -rf /var/lib/apt/lists/*
COPY --from=api /out/zoridd /usr/local/bin/zoridd
COPY --from=document /out/document.js /opt/zorid/document.js
ENV ZORID_ADDR=0.0.0.0:8080 ZORID_DOCUMENT_HELPER=/opt/zorid/document.js
EXPOSE 8080
USER bun
ENTRYPOINT ["zoridd"]
CMD ["serve"]
