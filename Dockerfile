# LSP-MCP server, containerized for Cloudflare Containers.
#
# The bridge spawns language servers as child processes, so it needs a real
# filesystem, a Node runtime, and the language-server binaries on PATH — none of
# which a Cloudflare Worker (V8 isolate) provides. A Worker in front proxies MCP
# Streamable HTTP requests to this container.
FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Copy sources before installing so the "prepare" hook (tsc) has inputs and the
# install's lifecycle script can build successfully in one layer.
COPY tsconfig.json ./
COPY src ./src
RUN npm ci && npm run build

FROM node:20-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Language servers the agent will drive. Add more (gopls, rust-analyzer, clangd,
# pyright…) as needed for the workspaces you target.
RUN npm install -g typescript typescript-language-server
# `typescript-language-server` resolves `typescript` by walking up from each
# source file, not via NODE_PATH. Keep a copy in /workspace/node_modules so it
# is found for any project mounted under /workspace that does not vendor its own.
RUN mkdir -p /workspace && cd /workspace && npm install typescript --no-save
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
# The workspace whose code the language servers analyze. Mount or COPY the repo
# here at deploy time; the HTTP entry reads files from the real filesystem.
ENV LSP_WORKSPACE=/workspace
ENV PORT=8080
EXPOSE 8080
CMD ["node", "dist/http.js"]
