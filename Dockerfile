FROM node:22-alpine
WORKDIR /app
COPY package.json index.html ./
COPY server ./server
COPY css ./css
COPY js ./js
COPY assets ./assets
RUN mkdir /data && chown node:node /data
USER node
ENV PORT=8080 DATA_DIR=/data
EXPOSE 8080
VOLUME /data
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8080/api/info || exit 1
CMD ["node", "server/index.js"]
