# Generic container build — works on Render (Docker runtime), Koyeb, Fly.io, etc.
# The native Render Blueprint (render.yaml) is the simpler path; this is the fallback.
FROM node:22-slim

WORKDIR /app

# Build tools so better-sqlite3 can compile if no prebuilt binary matches.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build && mkdir -p data && chown -R node:node /app

USER node
ENV NODE_ENV=production PORT=3000
EXPOSE 3000

CMD ["npm", "start"]
