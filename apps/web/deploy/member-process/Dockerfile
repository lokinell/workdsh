# syntax=docker/dockerfile:1.7
# Build from this directory: docker build -t workdsh/member-process .
ARG NODE_IMAGE=node:24.21.0-bookworm-slim
FROM ${NODE_IMAGE}

ARG DSH_VERSION=0.2.2-rc.5
ARG RELEASE_REVISION=r1

ENV MEMBER_PROCESS_RUNTIME_ROOT=/opt/workdsh/runtime \
    MEMBER_PROCESS_ACCOUNTS_ROOT=/var/lib/workdsh/members \
    MEMBER_PROCESS_STATE_ROOT=/var/lib/workdsh/state \
    MEMBER_PROCESS_HOST=0.0.0.0 \
    MEMBER_PROCESS_PORT=8080 \
    MEMBER_PROCESS_HEAP_MB=2048 \
    MEMBER_PROCESS_PROFILE=preview \
    NODE_ENV=production

RUN groupadd --gid 10001 member \
 && useradd --uid 10001 --gid member --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin member

WORKDIR /opt/workdsh
COPY package.json runtime.lock.json /opt/workdsh/member-process/
COPY src /opt/workdsh/member-process/src

# The lock file is the single source of truth for the official version. A build
# that disagrees with it fails before any package is installed.
RUN set -eux; \
    DSH_VERSION="${DSH_VERSION}" node -e "const lock=require('/opt/workdsh/member-process/runtime.lock.json'); if(lock.dshVersion!==process.env.DSH_VERSION) throw new Error('DSH_VERSION does not match runtime.lock.json')"

# Install only published official packages into an immutable release revision.
# The enterprise profile itself is a Web build artifact and is mounted read-only
# at <release>/profile; it is never composed or modified inside a member account.
RUN set -eux; \
    release="/opt/workdsh/runtime/releases/${RELEASE_REVISION}"; \
    mkdir -p "$release/profile"; \
    cd "$release"; \
    npm init --yes >/dev/null; \
    npm install --omit=dev --no-audit --no-fund "@deepseek-ai/dsh@${DSH_VERSION}"; \
    node -e "const v=require('$release/node_modules/@deepseek-ai/dsh/package.json').version; if(v!=='${DSH_VERSION}') throw new Error('Installed DSH version mismatch')"; \
    printf '{"revision":"%s","dshVersion":"%s","profile":"preview","launcher":"node_modules/@deepseek-ai/dsh/lib/bin.js","profileRoot":"profile"}\n' "${RELEASE_REVISION}" "${DSH_VERSION}" > release.json; \
    rm -f package-lock.json node_modules/.package-lock.json; \
    chown -R root:root /opt/workdsh/runtime; \
    chmod -R a-w /opt/workdsh/runtime

RUN chown -R root:root /opt/workdsh/member-process \
 && chmod -R a-w /opt/workdsh/member-process \
 && mkdir -p /var/lib/workdsh/members /var/lib/workdsh/state \
 && chown member:member /var/lib/workdsh/members /var/lib/workdsh/state \
 && chmod 700 /var/lib/workdsh/members /var/lib/workdsh/state \
 && printf '{"revision":"%s","version":"%s"}\n' "${RELEASE_REVISION}" "${DSH_VERSION}" > /var/lib/workdsh/state/current.json \
 && chown member:member /var/lib/workdsh/state/current.json

USER 10001:10001
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "/opt/workdsh/member-process/src/cli.mjs", "health", "--url", "http://127.0.0.1:8080/healthz"]

ENTRYPOINT ["node", "/opt/workdsh/member-process/src/cli.mjs", "serve"]
