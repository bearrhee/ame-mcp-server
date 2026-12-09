FROM node:20-alpine

WORKDIR /app

COPY --chown=node:node package.json ./
COPY --chown=node:node bin ./bin
COPY --chown=node:node src ./src
COPY --chown=node:node README.md ./

RUN chmod +x ./bin/ame-mcp-server.mjs

ENV NODE_ENV=production

USER node

ENTRYPOINT ["node", "/app/bin/ame-mcp-server.mjs"]
