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
COPY --from=deps /repo/packages/ingestion/node_modules ./packages/ingestion/node_modules
COPY tsconfig.base.json pnpm-workspace.yaml package.json ./
COPY packages/shared ./packages/shared
COPY packages/ingestion ./packages/ingestion
RUN pnpm --filter @modaco/shared build && pnpm --filter @modaco/ingestion build

FROM node:20-alpine AS runtime
WORKDIR /repo
ENV NODE_ENV=production
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/packages/shared ./packages/shared
COPY --from=build /repo/packages/ingestion ./packages/ingestion
COPY --from=build /repo/package.json ./package.json
CMD ["node", "packages/ingestion/dist/local/run-worker.js"]
