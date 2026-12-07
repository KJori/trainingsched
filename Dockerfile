# Exact Node and Alpine versions on purpose: the monthly maintenance PR bumps this line, so the
# image is only rebuilt with new system packages after a reviewed merge.
FROM node:26.14.0-alpine3.24
LABEL org.opencontainers.image.title="trainingsched" \
      org.opencontainers.image.description="Self-hosted training log and planner: Garmin sync, safe load rules, a Claude coach that can't add load" \
      org.opencontainers.image.source="https://github.com/KJori/trainingsched"
RUN apk add --no-cache tzdata
WORKDIR /app
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data TZ=Europe/Amsterdam TS_DOCKER=1
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY app ./app
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "server/server.js"]
