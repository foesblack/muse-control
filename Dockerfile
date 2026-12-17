FROM node:24-bookworm-slim

WORKDIR /app
COPY --chown=node:node package.json server.mjs integrations.mjs telegram.mjs mini-app.mjs ./
COPY --chown=node:node public ./public
COPY --chown=node:node ray ./ray
RUN install -d -o node -g node /app/data
USER node
VOLUME ["/app/data"]
EXPOSE 8080
CMD ["node", "server.mjs"]
