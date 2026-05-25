FROM node:24-alpine

WORKDIR /app
ENV HOST=0.0.0.0
ENV PORT=4173
ENV DATA_DIR=/data

COPY package.json ./
COPY server.js ./
COPY public ./public

RUN mkdir -p /data

EXPOSE 4173
CMD ["node", "server.js"]
