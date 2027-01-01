FROM node:22-alpine
WORKDIR /verify
COPY runner/runtimes.json runner/gateway.mjs runner/verify.mjs ./
USER node
CMD ["node", "verify.mjs"]
