# The dependency manifests with every workspace version set to 0.0.0
# (scripts/docker-dependency-manifests.mjs). A release changes only the version
# fields, so the npm ci layers below stay cached; the real manifests are copied
# back after each install.
FROM --platform=$BUILDPLATFORM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS manifests
WORKDIR /real
COPY package.json package-lock.json ./
COPY packages/lib/package.json packages/lib/
COPY packages/load-rules/package.json packages/load-rules/
COPY packages/ocpp-protocol/package.json packages/ocpp-protocol/
COPY packages/database/package.json packages/database/
COPY packages/payments/package.json packages/payments/
COPY packages/payment-terminals/package.json packages/payment-terminals/
COPY packages/services/package.json packages/services/
COPY packages/ai/package.json packages/ai/
COPY packages/sim-providers/package.json packages/sim-providers/
COPY packages/api/package.json packages/api/
COPY packages/ocpp/package.json packages/ocpp/
COPY packages/v2g-exi/package.json packages/v2g-exi/
COPY packages/ocpi/package.json packages/ocpi/
COPY packages/csms/package.json packages/csms/
COPY packages/portal/package.json packages/portal/
COPY packages/codegen/package.json packages/codegen/
COPY packages/css/package.json packages/css/
COPY packages/octt/package.json packages/octt/
COPY packages/ocpi-simulator/package.json packages/ocpi-simulator/
COPY packages/worker/package.json packages/worker/
COPY scripts/docker-dependency-manifests.mjs /tmp/docker-dependency-manifests.mjs
RUN node /tmp/docker-dependency-manifests.mjs /real /app

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS deps
# A registry connection reset (ECONNRESET) failed whole release builds; retry longer.
ENV npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000

WORKDIR /app

COPY --from=manifests /app/ ./

RUN npm ci --ignore-scripts
COPY --from=manifests /real/ ./

FROM deps AS build

COPY tsconfig.base.json tsconfig.json ./
COPY scripts/build.mjs scripts/build.mjs
# The bundle embeds the OCPP schemas of the conformance runner (embedOcttSchemasPlugin).
COPY schemas/ schemas/
COPY packages/lib/ packages/lib/
COPY packages/load-rules/ packages/load-rules/
COPY packages/ocpp-protocol/ packages/ocpp-protocol/
COPY packages/database/ packages/database/
COPY packages/payments/ packages/payments/
COPY packages/payment-terminals/ packages/payment-terminals/
COPY packages/services/ packages/services/
COPY packages/sim-providers/ packages/sim-providers/
COPY packages/ai/ packages/ai/
COPY packages/ocpp/ packages/ocpp/
COPY packages/v2g-exi/ packages/v2g-exi/
COPY packages/css/ packages/css/
COPY packages/octt/ packages/octt/
COPY packages/worker/ packages/worker/

RUN node scripts/build.mjs worker

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
# A registry connection reset (ECONNRESET) failed whole release builds; retry longer.
ENV npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000

# Noto Sans CJK (Regular and Bold collections) for Chinese scheduled
# report PDFs (packages/services/src/pdf-fonts.ts). The dpkg exclude skips the
# package's serif collections, which the PDFs do not use.
RUN echo 'path-exclude=/usr/share/fonts/opentype/noto/NotoSerifCJK-*' > /etc/dpkg/dpkg.cfg.d/exclude-noto-serif-cjk \
    && apt-get update \
    && apt-get install -y --no-install-recommends fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=manifests /app/ ./

RUN npm ci --omit=dev --ignore-scripts && npm rebuild argon2 && rm -rf node_modules/pdfjs-dist node_modules/@napi-rs
COPY --from=manifests /real/ ./

COPY --from=build /app/dist/worker.mjs dist/worker.mjs
COPY --from=build /app/dist/worker.mjs.map dist/worker.mjs.map
COPY packages/api/src/templates/ templates/api/
COPY packages/ocpp/src/templates/ templates/ocpp/

# The licences of what the image carries, libvips (LGPL-3.0) among them.
COPY LICENSE.md THIRD_PARTY_NOTICES.md ./
COPY licenses/ licenses/

LABEL org.opencontainers.image.source="https://github.com/EVtivity/evtivity-csms"
LABEL org.opencontainers.image.licenses="BUSL-1.1"
LABEL org.opencontainers.image.vendor="EVtivity"

COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/evtivity-entrypoint

USER node

# Production unless the deployment says otherwise: an unset NODE_ENV would
# otherwise reach the development defaults of a hand-written deployment.
ENV NODE_ENV=production
ENV NODE_OPTIONS="--enable-source-maps"
ENV API_TEMPLATES_DIR="/app/templates/api"
ENV OCPP_TEMPLATES_DIR="/app/templates/ocpp"

# Declare /tmp so ECS on Fargate copies it (root-owned, mode 1777) into the
# scratch volume the task mounts there. Without VOLUME, Fargate creates the
# volume as root 0755 and the node user cannot write to it under a read-only
# root filesystem. Kubernetes ignores VOLUME.
VOLUME ["/tmp"]
ENTRYPOINT ["evtivity-entrypoint"]
CMD ["node", "dist/worker.mjs"]
