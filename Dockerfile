FROM node:24-alpine
ENV NODE_ENV=production DATA_DIR=/data PORT=8080 TZ=Europe/Berlin
RUN apk add --no-cache tzdata
WORKDIR /app
# /app = Version im Image (Rückfall), launcher/ = Starter. Updates landen in /data/app.
COPY package.json ./
COPY src ./src
COPY public ./public
COPY launcher ./launcher
COPY iobroker ./iobroker
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=180s CMD wget -qO- http://127.0.0.1:8080/api/me >/dev/null || exit 1
CMD ["node", "--max-old-space-size=48", "launcher/launcher.js"]
