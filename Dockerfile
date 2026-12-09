FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY bin ./bin
COPY src ./src
COPY README.md ./

RUN chmod +x ./bin/ame-mcp-server.mjs

ENV NODE_ENV=production

ENTRYPOINT ["node", "/app/bin/ame-mcp-server.mjs"]
