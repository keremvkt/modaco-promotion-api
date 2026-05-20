FROM node:20-alpine AS deps
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/api/package.json packages/api/package.json
COPY packages/ingestion/package.json packages/ingestion/package.json
RUN pnpm install --frozen-lockfile || pnpm install

FROM node:20-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=deps /repo/packages/api/node_modules ./packages/api/node_modules
COPY tsconfig.base.json pnpm-workspace.yaml package.json ./
COPY packages/shared ./packages/shared
COPY packages/api ./packages/api
RUN pnpm --filter @modaco/shared build && pnpm --filter @modaco/api build

FROM node:20-alpine AS runtime
WORKDIR /repo
ENV NODE_ENV=production
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/packages/shared ./packages/shared
COPY --from=build /repo/packages/api ./packages/api
COPY --from=build /repo/package.json ./package.json
EXPOSE 3000
CMD ["node", "packages/api/dist/server.js"]
