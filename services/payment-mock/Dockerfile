FROM node:22-alpine AS build
WORKDIR /app
COPY services/payment-mock/package*.json ./
RUN npm ci
COPY services/payment-mock/ ./
RUN npm run build

FROM node:22-alpine AS production-deps
WORKDIR /app
COPY services/payment-mock/package*.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --chown=node:node --from=production-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/package.json ./package.json
COPY --chown=node:node --from=build /app/dist ./dist
EXPOSE 3002
USER node
CMD ["npm", "start"]
