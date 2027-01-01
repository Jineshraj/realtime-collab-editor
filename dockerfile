FROM node:22-alpine AS frontend
WORKDIR /frontend
COPY Frontend/package*.json ./
RUN npm ci
COPY Frontend/ ./
RUN npm run build

FROM node:22-alpine
WORKDIR /app/Backend
COPY Backend/package*.json ./
RUN npm ci --omit=dev
COPY Backend/server.js ./
COPY Backend/services/ ./services/
COPY Backend/problems.json ./
COPY runner/gateway.mjs runner/transport.mjs runner/runtimes.json /app/runner/
COPY --from=frontend /frontend/dist/ ./public/
RUN mkdir -p data && chown node:node data
ENV HOST=0.0.0.0
USER node
CMD ["node", "server.js"]
