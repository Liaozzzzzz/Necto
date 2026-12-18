# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS admin-build
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/admin/package.json apps/admin/package.json
COPY packages/web-shared/package.json packages/web-shared/package.json
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY apps/admin apps/admin
COPY packages/web-shared packages/web-shared
RUN npm run build:admin

FROM golang:1.23.5-alpine AS server-build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=admin-build /src/apps/admin/dist ./apps/admin/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/nectod ./cmd/nectod \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/necto ./cmd/necto

FROM alpine:3.21
RUN apk add --no-cache ca-certificates \
 && addgroup -S necto \
 && adduser -S -G necto -h /var/lib/necto necto
COPY --from=server-build /out/nectod /usr/local/bin/nectod
COPY --from=server-build /out/necto /usr/local/bin/necto
COPY deploy/docker/necto.toml /etc/necto/necto.toml
RUN mkdir -p /var/lib/necto /etc/necto \
 && chown -R necto:necto /var/lib/necto /etc/necto \
 && chmod 0700 /var/lib/necto

USER necto
EXPOSE 8080
VOLUME ["/var/lib/necto"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["/usr/local/bin/nectod", "--config", "/etc/necto/necto.toml"]
