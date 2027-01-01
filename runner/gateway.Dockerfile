FROM node:22-alpine
WORKDIR /gateway
COPY runner/gateway.mjs runner/transport.mjs runner/server.mjs runner/runtimes.json ./
USER node
EXPOSE 8443
CMD ["node","server.mjs"]
