#!/usr/bin/env bash
# =============================================================================
# WhatsApp OCR CRM — Ubuntu/Debian deploy (nginx reverse proxy, PM2, Postgres)
#
# Run from the app directory (contains backend/ + frontend/), e.g.:
#   /opt/retail-intelligence/Whatsapp-OCR-CRM
#
# Usage:
#   sudo ./deploy.sh              # first-time server setup
#   sudo ./deploy.sh --update     # pull, build, migrate, reload PM2
#
# Common env overrides:
#   APP_ROOT=/opt/.../Whatsapp-OCR-CRM
#   DEPLOY_GIT_ROOT=/opt/retail-intelligence   # parent repo for git pull
#   DEPLOY_BRANCH=subh231004
#   DEPLOY_PUBLIC_URL=http://103.190.92.231:8080
#   NGINX_LISTEN_PORT=8080                     # use 8080 when Apache uses :80
#   DEPLOY_USER=root
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="${APP_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
if [[ -f "$APP_ROOT/.deploy.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$APP_ROOT/.deploy.env"
  set +a
fi
ENV_FILE="$APP_ROOT/.env"
BACKEND_ENV_FILE="$APP_ROOT/backend/.env"
LOG_DIR="$APP_ROOT/logs"
ECOSYSTEM="$APP_ROOT/deploy/ecosystem.config.cjs"
NGINX_SITE="/etc/nginx/sites-available/mahabir-crm"
APACHE_SITE="/etc/apache2/sites-available/mahabir-crm.conf"

DB_NAME="${DB_NAME:-whatsapp_crm}"
DB_USER="${DB_USER:-whatsapp_crm}"
BACKEND_PORT="${BACKEND_PORT:-4000}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"
NGINX_LISTEN_PORT="${NGINX_LISTEN_PORT:-8080}"
NODE_MAJOR="${NODE_MAJOR:-20}"
DEPLOY_USER="${DEPLOY_USER:-root}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-admin@example.com}"
# nginx on alternate port (default), or "apache" for domain vhost on :80
PROXY_MODE="${PROXY_MODE:-nginx}"

UPDATE_ONLY=0

log()  { printf '\033[1;34m[deploy:ubuntu]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[deploy:ubuntu]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[deploy:ubuntu]\033[0m %s\n' "$*" >&2; exit 1; }

for arg in "$@"; do
  case "$arg" in
    --update) UPDATE_ONLY=1 ;;
    -h|--help)
      echo "Usage: sudo $0 [--update]"
      echo "  (no flag)   Full install (apt, Postgres, Redis, Node, PM2, nginx)"
      echo "  --update    git pull, npm build, prisma db push, PM2 reload"
      exit 0
      ;;
    *) die "Unknown option: $arg" ;;
  esac
done

require_root() {
  [[ "${EUID:-$(id -u)}" -eq 0 ]] || die "Run as root: sudo $0 $*"
}

resolve_git_root() {
  if [[ -n "${DEPLOY_GIT_ROOT:-}" && -d "${DEPLOY_GIT_ROOT}/.git" ]]; then
    echo "$DEPLOY_GIT_ROOT"
    return 0
  fi
  if [[ -d "$APP_ROOT/.git" ]]; then
    echo "$APP_ROOT"
    return 0
  fi
  local parent
  parent="$(dirname "$APP_ROOT")"
  if [[ -d "$parent/.git" ]]; then
    echo "$parent"
    return 0
  fi
  return 1
}

read_env_val() {
  local key="$1" default="${2:-}"
  if [[ -f "$ENV_FILE" ]] && grep -q "^${key}=" "$ENV_FILE"; then
    grep "^${key}=" "$ENV_FILE" | head -1 | cut -d= -f2- | sed 's/^"//;s/"$//'
  else
    echo "$default"
  fi
}

public_base_url() {
  if [[ -n "${DEPLOY_PUBLIC_URL:-}" ]]; then
    echo "$DEPLOY_PUBLIC_URL"
    return
  fi
  local from_env
  from_env="$(read_env_val FRONTEND_URL "")"
  [[ -n "$from_env" ]] && echo "$from_env"
}

ensure_env_file() {
  [[ -f "$ENV_FILE" ]] || die "Missing $ENV_FILE — create it before deploy"
  sed -i 's/\r$//' "$ENV_FILE"
  ln -sf ../.env "$BACKEND_ENV_FILE" 2>/dev/null || true
  chmod 600 "$ENV_FILE"
}

npm_install_dir() {
  local dir="$1" label="$2"
  log "Installing npm dependencies ($label)…"
  cd "$dir"
  rm -rf node_modules
  if [[ -f package-lock.json ]]; then
    npm ci || npm install
  else
    npm install
  fi
}

git_pull() {
  local git_root
  git_root="$(resolve_git_root)" || {
    warn "No git repository found — skipping git pull"
    return 0
  }
  log "Pulling latest code from $git_root …"
  cd "$git_root"
  git fetch origin
  if [[ -n "${DEPLOY_BRANCH:-}" ]]; then
    git checkout "$DEPLOY_BRANCH"
  fi
  git pull --ff-only || warn "git pull failed — continuing with current tree"
}

build_backend() {
  log "Building backend…"
  npm_install_dir "$APP_ROOT/backend" "backend"
  cd "$APP_ROOT/backend"
  npx prisma generate
  npm run build
}

sync_database() {
  log "Syncing database schema…"
  cd "$APP_ROOT/backend"
  if [[ "$UPDATE_ONLY" -eq 0 ]]; then
    npx prisma db push --accept-data-loss
    run_seed || warn "Seed skipped or failed"
  else
    npx prisma db push
  fi
}

run_seed() {
  cd "$APP_ROOT/backend"
  if [[ ! -d node_modules/tsx ]]; then
    npm install -D tsx
  fi
  npx tsx prisma/seed.ts
}

build_frontend() {
  local socket_url
  socket_url="$(public_base_url)"
  [[ -n "$socket_url" ]] || socket_url="http://127.0.0.1:${FRONTEND_PORT}"
  log "Building frontend (NEXT_PUBLIC_SOCKET_URL=$socket_url)…"
  npm_install_dir "$APP_ROOT/frontend" "frontend"
  cd "$APP_ROOT/frontend"
  rm -rf .next
  NEXT_PUBLIC_SOCKET_URL="$socket_url" npm run build
  [[ -d .next ]] || die "Frontend build failed — .next missing"
}

free_port() {
  local port="$1"
  if command -v fuser >/dev/null 2>&1; then
    fuser -k "${port}/tcp" 2>/dev/null || true
  fi
  sleep 1
}

setup_pm2() {
  log "Starting / reloading PM2…"
  mkdir -p "$LOG_DIR"
  export APP_ROOT
  export DEPLOY_USER
  export DEPLOY_DOMAIN="${DEPLOY_DOMAIN:-$(public_base_url | sed -E 's|https?://||; s|:.*||')}"

  cd "$APP_ROOT"
  local pm2_cmd="$APP_ROOT/deploy/pm2.sh"
  chmod +x "$pm2_cmd" "$APP_ROOT/deploy/diagnose.sh" 2>/dev/null || true

  if "$pm2_cmd" describe mahabir-crm-backend &>/dev/null; then
    "$pm2_cmd" restart mahabir-crm-backend --update-env
  else
    "$pm2_cmd" start "$ECOSYSTEM" --only mahabir-crm-backend
  fi

  "$pm2_cmd" stop mahabir-crm-frontend 2>/dev/null || true
  "$pm2_cmd" delete mahabir-crm-frontend 2>/dev/null || true
  free_port "$FRONTEND_PORT"
  "$pm2_cmd" start "$ECOSYSTEM" --only mahabir-crm-frontend --update-env

  "$pm2_cmd" save
  if [[ "$UPDATE_ONLY" -eq 0 ]]; then
    pm2 startup systemd -u "$DEPLOY_USER" --hp "${HOME:-/root}" 2>/dev/null | grep -E '^sudo' | bash || true
  fi
}

write_nginx_site() {
  local listen_port="${1:-$NGINX_LISTEN_PORT}"
  log "Writing nginx site (listen :${listen_port})…"
  cat > "$NGINX_SITE" <<EOF
server {
    listen ${listen_port};
    listen [::]:${listen_port};
    server_name _;

    client_max_body_size 50M;

    location /socket.io/ {
        proxy_pass http://127.0.0.1:${BACKEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location /api {
        proxy_pass http://127.0.0.1:${BACKEND_PORT};
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location /webhooks {
        proxy_pass http://127.0.0.1:${BACKEND_PORT}/api/webhooks;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location / {
        proxy_pass http://127.0.0.1:${FRONTEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
  ln -sf "$NGINX_SITE" /etc/nginx/sites-enabled/mahabir-crm
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemctl restart nginx
}

write_apache_site() {
  local domain="${DEPLOY_DOMAIN:-}"
  [[ -n "$domain" ]] || die "Set DEPLOY_DOMAIN for PROXY_MODE=apache"
  log "Writing Apache vhost for $domain …"
  a2enmod proxy proxy_http proxy_wstunnel rewrite headers 2>/dev/null || true
  cat > "$APACHE_SITE" <<EOF
<VirtualHost *:80>
    ServerName ${domain}

    ProxyPreserveHost On
    RequestHeader set X-Forwarded-Proto "http"

    RewriteEngine On
    RewriteCond %{HTTP:Upgrade} =websocket [NC]
    RewriteRule ^/socket.io/(.*) ws://127.0.0.1:${BACKEND_PORT}/socket.io/\$1 [P,L]

    ProxyPass /socket.io/ http://127.0.0.1:${BACKEND_PORT}/socket.io/
    ProxyPassReverse /socket.io/ http://127.0.0.1:${BACKEND_PORT}/socket.io/

    ProxyPass /api http://127.0.0.1:${BACKEND_PORT}/api
    ProxyPassReverse /api http://127.0.0.1:${BACKEND_PORT}/api

    ProxyPass /webhooks http://127.0.0.1:${BACKEND_PORT}/api/webhooks
    ProxyPassReverse /webhooks http://127.0.0.1:${BACKEND_PORT}/api/webhooks

    ProxyPass / http://127.0.0.1:${FRONTEND_PORT}/
    ProxyPassReverse / http://127.0.0.1:${FRONTEND_PORT}/
</VirtualHost>
EOF
  a2ensite mahabir-crm.conf
  apache2ctl configtest
  systemctl reload apache2
}

setup_proxy() {
  case "$PROXY_MODE" in
    nginx)
      write_nginx_site "$NGINX_LISTEN_PORT"
      ;;
    apache)
      write_apache_site
      ;;
    none)
      warn "PROXY_MODE=none — skipping reverse proxy config"
      ;;
    *)
      die "Unknown PROXY_MODE=$PROXY_MODE (use nginx, apache, or none)"
      ;;
  esac
}

apt_install() {
  log "Installing system packages…"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y curl git nginx certbot python3-certbot-nginx \
    redis-server postgresql postgresql-contrib postgresql-16-pgvector \
    build-essential python3 chromium-browser \
    fonts-liberation libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 \
    libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libgtk-3-0t64 \
    libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcomposite1 libxdamage1 \
    libxext6 libxfixes3 libxi6 libxrandr2 libxrender1 libxtst6
  if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt "$NODE_MAJOR" ]]; then
    curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
    apt-get install -y nodejs
  fi
  npm install -g pm2
  systemctl enable --now postgresql redis-server
}

setup_postgres() {
  log "Ensuring PostgreSQL database…"
  local db_pass="${DB_PASS:-}"
  if [[ -z "$db_pass" ]]; then
    db_pass="$(openssl rand -base64 24 | tr -d '/+=' | head -c 32)"
    echo "Generated DB_PASS (save this): $db_pass"
  fi
  sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'" | grep -q 1 || \
    sudo -u postgres psql -c "CREATE USER \"${DB_USER}\" WITH PASSWORD '${db_pass}';"
  sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1 || \
    sudo -u postgres psql -c "CREATE DATABASE \"${DB_NAME}\" OWNER \"${DB_USER}\";"
  sudo -u postgres psql -d "$DB_NAME" -c "CREATE EXTENSION IF NOT EXISTS vector;"
  sudo -u postgres psql -d "$DB_NAME" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;"
  if [[ -f "$ENV_FILE" ]]; then
    sed -i "s|^DATABASE_URL=.*|DATABASE_URL=postgresql://${DB_USER}:${db_pass}@127.0.0.1:5432/${DB_NAME}|" "$ENV_FILE"
    sed -i 's|^REDIS_URL=.*|REDIS_URL=redis://127.0.0.1:6379|' "$ENV_FILE"
  fi
}

health_check() {
  log "Health checks…"
  sleep 3
  curl -sf "http://127.0.0.1:${BACKEND_PORT}/api/health" >/dev/null \
    && log "Backend OK :${BACKEND_PORT}" \
    || warn "Backend health failed on :${BACKEND_PORT}"
  curl -sf "http://127.0.0.1:${FRONTEND_PORT}/" >/dev/null \
    && log "Frontend OK :${FRONTEND_PORT}" \
    || warn "Frontend health failed on :${FRONTEND_PORT}"
  if [[ "$PROXY_MODE" == "nginx" ]]; then
    curl -sf "http://127.0.0.1:${NGINX_LISTEN_PORT}/api/health" >/dev/null \
      && log "Nginx proxy OK :${NGINX_LISTEN_PORT}" \
      || warn "Nginx proxy check failed on :${NGINX_LISTEN_PORT}"
  fi
  local base
  base="$(public_base_url)"
  [[ -n "$base" ]] && log "Public URL: ${base}"
}

full_install() {
  apt_install
  setup_postgres
  ensure_env_file
  git_pull
  build_backend
  sync_database
  build_frontend
  setup_pm2
  setup_proxy
  health_check
  log "Full install complete."
}

incremental_update() {
  ensure_env_file
  git_pull
  build_backend
  sync_database
  build_frontend
  setup_pm2
  if [[ "$PROXY_MODE" == "nginx" ]] && systemctl is-active nginx &>/dev/null; then
    nginx -t && systemctl reload nginx
  fi
  health_check
  log "Update complete."
}

# ── Main ──────────────────────────────────────────────────────────────────────
require_root
[[ -f "$APP_ROOT/backend/package.json" ]] || die "Invalid APP_ROOT (missing backend/package.json): $APP_ROOT"

log "APP_ROOT=$APP_ROOT"
if git_root="$(resolve_git_root 2>/dev/null)"; then
  log "GIT_ROOT=$git_root"
fi

if [[ "$UPDATE_ONLY" -eq 1 ]]; then
  incremental_update
else
  full_install
fi
