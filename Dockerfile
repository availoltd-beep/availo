# Availo API (apps/api). Built from the repository root: docker build -t availo-api .
# The API runs its TypeScript sources with tsx, as in development, so the image carries
# the workspace packages it imports rather than a separate compiled bundle.
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN corepack enable

# Amazon RDS certificate authorities, so the database connection verifies the server (NFR-SEC-03).
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/rds-global-bundle.pem

WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile --production=false --filter availo --filter "@availo/api..." \
 && pnpm store prune

USER node
EXPOSE 3000
CMD ["sh", "apps/api/docker-entrypoint.sh"]
