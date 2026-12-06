# DevOps Galaxy: one image, one process, one port.
#
#   docker build -t devops-galaxy .
#   docker run --rm -p 127.0.0.1:3000:3000 devops-galaxy        # then open http://localhost:3000
#
# The Express backend serves the built frontend as well as the API (same origin, no CORS). Nothing about
# the environment is baked in: the GitHub token, the service list and the page's API URL are all runtime
# settings (see docker-compose.yml and README.md), so this image can be built once and run anywhere.
# No secret is ever COPY'd or passed as a build argument; .dockerignore keeps .env files out of the context.

ARG NODE_VERSION=24

# --- 1. build the frontend ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS frontend-build
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# --- 2. backend dependencies (production only) -------------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS backend-deps
WORKDIR /build/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# --- 3. the runtime image ----------------------------------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    STATIC_DIR=/app/frontend/dist
WORKDIR /app/backend

COPY --from=backend-deps --chown=node:node /build/backend/node_modules ./node_modules
COPY --chown=node:node backend/package.json ./
COPY --chown=node:node backend/src ./src
# Only the committed (public) services; mount your own over this directory to change them (docker-compose.yml)
COPY --chown=node:node backend/data/services.json ./data/services.json
COPY --from=frontend-build --chown=node:node /build/frontend/dist /app/frontend/dist

USER node
EXPOSE 3000

# /live, not /ready: an outage at GitHub or an expired token must never get a healthy process restarted.
# What is wrong with the data is in /api/health. Node is already here, so there is no curl to install.
# (This talks to 127.0.0.1, so it assumes HOST is 0.0.0.0 or ::, which the image sets.)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health/live',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Exec form, and `node` not `npm start`: SIGTERM must reach the server, which then shuts down cleanly.
CMD ["node", "src/server.js"]
