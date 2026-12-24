# One file, two images. docker-compose.yml picks each one with "target".

# --- Backend: Node.js API. It has no npm dependencies, so there is no install step. ---
FROM node:22-alpine AS backend
ENV NODE_ENV=production
WORKDIR /app
COPY shared ./shared
COPY backend ./backend
# The simulated VMs are stored in /data, owned by the unprivileged "node" user.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:3000/api/live || exit 1
CMD ["node", "backend/server.js"]

# --- Frontend: nginx serves the web page and forwards /api to the backend. ---
FROM nginxinc/nginx-unprivileged:stable-alpine AS frontend
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY frontend/index.html frontend/styles.css frontend/app.js frontend/favicon.svg /usr/share/nginx/html/
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:8080/ || exit 1
