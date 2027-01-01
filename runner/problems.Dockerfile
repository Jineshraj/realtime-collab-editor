FROM node:22-alpine
WORKDIR /verify
COPY runner/gateway.mjs runner/runtimes.json ./runner/
COPY Backend/problems.json ./Backend/
COPY Backend/scripts/verifyProblems.mjs ./Backend/scripts/
COPY Backend/problems ./Backend/problems/
COPY Backend/services/problems.js ./Backend/services/
USER node
CMD ["node", "Backend/scripts/verifyProblems.mjs"]
