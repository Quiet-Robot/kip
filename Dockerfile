# Experimental: run Kip in a container.
#   docker build -t kip .
#   docker run -p 8484:8484 --env-file .env -v "$PWD/kip.config.json:/config/kip.config.json:ro" \
#     -v "$PWD/documents:/documents:ro" -v kip-data:/app/data kip
# In kip.config.json set "documents": "/documents".
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm ci --omit=dev && mkdir -p /app/data /config /documents && chown -R node:node /app/data
ENV HOST=0.0.0.0 PORT=8484 KIP_CONFIG=/config/kip.config.json
VOLUME ["/app/data"]
EXPOSE 8484
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "apps/kip/src/main.ts"]
