FROM node:22-alpine AS build
WORKDIR /app
COPY apps/web/package*.json ./
RUN npm ci
COPY apps/web/ ./
ARG API_URL=http://api:3000
ENV API_URL=$API_URL
RUN npm run build

FROM node:22-alpine AS production-deps
WORKDIR /app
COPY apps/web/package*.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV API_URL=http://api:3000
COPY --chown=node:node --from=production-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/package.json ./package.json
COPY --chown=node:node --from=build /app/.next ./.next
COPY --chown=node:node --from=build /app/next.config.mjs ./next.config.mjs
EXPOSE 3001
USER node
CMD ["sh", "-c", "npm run start -- -p ${PORT:-3001}"]
