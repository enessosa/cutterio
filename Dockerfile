FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY public ./public
RUN mkdir data && chown node:node data
USER node
EXPOSE 2445
CMD ["node", "dist/src/server.js"]
