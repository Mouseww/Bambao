FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @bambao/web build

FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssh-client && rm -rf /var/lib/apt/lists/*
RUN corepack enable && useradd -m -u 10001 bambao && mkdir /data /workspace && chown bambao /data /workspace
COPY --from=build --chown=bambao /app /app
USER bambao
ENV BAMBAO_HOST=0.0.0.0 \
    BAMBAO_PORT=7420 \
    BAMBAO_HOME=/data \
    BAMBAO_CWD=/workspace
VOLUME ["/data", "/workspace"]
EXPOSE 7420
# BAMBAO_TOKEN (>=16 chars) is required at runtime; the server refuses to listen publicly without it.
# Remote update from the app: set BAMBAO_UPDATE_COMMAND (a command that pulls/rebuilds; the server then exits so the restart policy starts the new one), or BAMBAO_SELF_UPDATE=1 for a git checkout.
# The built-in Bambao gateway needs no secret in the image: sign in once from the account page and the server registers
# a device key (kept in /data/center.json) that signs the gateway handshake. Keep /data on a volume so the login survives
# container rebuilds.
CMD ["node", "apps/server/src/main.ts"]
