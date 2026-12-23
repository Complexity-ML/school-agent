# The Minecraft bot. Started by docker-compose.yml; built from the root of the repository:
#   docker build -f bot/Dockerfile .
FROM node:22-slim
# libexpat: needed by canvas, which the cameras load.
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/bot
COPY bot/package.json bot/package-lock.json ./
COPY bot/patches patches
RUN npm ci && node -e 'require("canvas")'
COPY bot/src src
COPY bot/public public
# The combo wiki, shared with the app.
COPY crates/school-agent-core/wiki /app/crates/school-agent-core/wiki
RUN mkdir agents && chown node:node agents
USER node
CMD ["node", "src/index.js"]
