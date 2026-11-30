# One container serves the website, /api, /ws and /health on port 7860 (a
# Hugging Face Docker Space). The source is fetched from the public repository
# at SOURCE_REF (a branch, tag or full commit sha), so this Space repo holds only
# this file and the README. Change SOURCE_REF and push to rebuild.
FROM oven/bun:1

ARG SOURCE_REF=claude/ecstatic-bell-swhzba
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN curl -fsSL "https://codeload.github.com/aarsh-mehta/mono-deal/tar.gz/${SOURCE_REF}" \
  | tar -xz --strip-components=1

# Website
WORKDIR /src/client
RUN bun install --frozen-lockfile && bun run build

# Server, with the built website beside it
WORKDIR /src/server
RUN bun install --frozen-lockfile --production \
 && cp -r /src/client/dist ./public

# A Space runs as a non-root user and has no disk that outlives it: keep the
# little the server writes in /tmp.
ENV NODE_ENV=production \
    PORT=7860 \
    BOT_STRATEGY=planner \
    ANALYTICS_ENABLED=false \
    ROOM_SNAPSHOT_PATH=/tmp/rooms.json \
    NOTICE_PATH=/tmp/notice.json
USER bun
EXPOSE 7860
CMD ["bun", "src/index.ts"]
