#!/usr/bin/env bash
# Build the Flightdeck production stack on the deploy VM.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
plan="$root"
host="${DEPLOY_HOST:-deploy}"
remote="/opt/personal-cloud/apps/flightdeck"
url="https://100.85.88.36:8443" # gitleaks:allow

if [[ ! -e "$plan/.git" ]]; then
  echo "missing $plan/.git" >&2
  exit 1
fi

tag="$(git -C "$plan" rev-parse --short HEAD)"
if [[ -n "$(git -C "$plan" status --porcelain)" ]]; then
  tag="${tag}-dirty"
fi

echo "shipping flightdeck ${tag} to ${host}"

ssh -o BatchMode=yes "$host" "rm -rf '$remote/src' && mkdir -p '$remote/src'"

tar -C "$plan" \
  --exclude '.git' \
  --exclude '.beads' \
  --exclude '.beads.gate.lock' \
  --exclude 'forks' \
  --exclude 'deploy' \
  --exclude 'notes.md' \
  --exclude 'AGENTS.md' \
  --exclude 'node_modules' \
  --exclude '.next' \
  --exclude 'dist' \
  --exclude '.turbo' \
  --exclude '.env' \
  --exclude '.env.*' \
  --exclude '*.log' \
  -czf - . | ssh -o BatchMode=yes "$host" "tar -C '$remote/src' -xzf -"

scp -q "$root/deploy/compose.yaml" "$host:$remote/compose.yaml"
scp -q "$root/deploy/Caddyfile" "$host:$remote/Caddyfile"
scp -q "$root/deploy/hooks.Caddyfile" "$host:$remote/hooks.Caddyfile"

ssh -o BatchMode=yes "$host" "bash -s" -- "$tag" <<'EOF'
set -euo pipefail
tag="$1"
remote="/opt/personal-cloud/apps/flightdeck"
old="/opt/personal-cloud/apps/itsaplan"
tls_ip="100.85.88.36" # gitleaks:allow
env_file="$remote/.env"
site="/opt/personal-cloud/platform/caddy/sites/flightdeck.caddy"

rand() {
  openssl rand -hex 32
}

set_env() {
  local key="$1" value="$2"
  if grep -q "^${key}=" "$env_file"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$env_file"
  else
    printf '%s=%s\n' "$key" "$value" >> "$env_file"
  fi
}

# A previous ship may have written a fresh .env under the new path. The live
# stack still keeps its secrets and Postgres role in the old directory.
if [[ -f "$old/.env" ]]; then
  live_user="$(grep '^POSTGRES_USER=' "$old/.env" | cut -d= -f2- || true)"
  current_user=""
  if [[ -f "$env_file" ]]; then
    current_user="$(grep '^POSTGRES_USER=' "$env_file" | cut -d= -f2- || true)"
  fi
  if [[ ! -f "$env_file" || ( -n "$live_user" && "$current_user" != "$live_user" ) ]]; then
    cp "$old/.env" "$env_file"
    chmod 600 "$env_file"
    echo "copied live secrets from $old/.env"
  fi
fi
if [[ -d "$old/certs" ]]; then
  mkdir -p "$remote/certs"
  if [[ -f "$old/certs/cert.pem" && -f "$old/certs/key.pem" ]]; then
    cp "$old/certs/cert.pem" "$old/certs/key.pem" "$remote/certs/"
    chmod 600 "$remote/certs/key.pem"
    chmod 644 "$remote/certs/cert.pem"
  fi
  if [[ -f "$old/certs/ca.crt" ]]; then
    cp "$old/certs/ca.crt" "$remote/certs/ca.crt"
  fi
fi

if [[ ! -f "$env_file" ]]; then
  umask 077
  cat > "$env_file" <<ENV
IMAGE_TAG=${tag}
POSTGRES_USER=flightdeck
POSTGRES_DB=flightdeck
POSTGRES_PASSWORD=$(rand)
BETTER_AUTH_SECRET=$(rand)
APP_ENCRYPTION_KEY=$(rand)
S3_BUCKET=planner-attachments
S3_ACCESS_KEY_ID=flightdeck
S3_SECRET_ACCESS_KEY=$(rand)
S3_REGION=us-east-1
API_URL=https://flightdeck.personal-cloud.ts.net/api
APP_URL=https://flightdeck.personal-cloud.ts.net,https://itsaplan.personal-cloud.ts.net,https://100.85.88.36:8443 # gitleaks:allow
SSRF_ALLOWED_HOSTS=100.85.88.36,flightdeck.personal-cloud.ts.net,itsaplan.personal-cloud.ts.net # gitleaks:allow
TELEMETRY_DISABLED=1
ENV
  chmod 600 "$env_file"
  echo "wrote $env_file"
else
  chmod 600 "$env_file"
  set_env IMAGE_TAG "$tag"
  set_env API_URL "https://flightdeck.personal-cloud.ts.net/api"
  set_env APP_URL "https://flightdeck.personal-cloud.ts.net,https://itsaplan.personal-cloud.ts.net,https://100.85.88.36:8443" # gitleaks:allow
  current="$(grep '^SSRF_ALLOWED_HOSTS=' "$env_file" | cut -d= -f2- || true)"
  if [[ -z "$current" ]]; then
    set_env SSRF_ALLOWED_HOSTS "100.85.88.36" # gitleaks:allow
  elif [[ ",${current}," != *",100.85.88.36,"* ]]; then # gitleaks:allow
    set_env SSRF_ALLOWED_HOSTS "${current},100.85.88.36" # gitleaks:allow
  fi
  current="$(grep '^SSRF_ALLOWED_HOSTS=' "$env_file" | cut -d= -f2- || true)"
  if [[ ",${current}," != *",flightdeck.personal-cloud.ts.net,"* ]]; then
    set_env SSRF_ALLOWED_HOSTS "${current},flightdeck.personal-cloud.ts.net"
  fi
  current="$(grep '^SSRF_ALLOWED_HOSTS=' "$env_file" | cut -d= -f2- || true)"
  if [[ ",${current}," != *",itsaplan.personal-cloud.ts.net,"* ]]; then
    set_env SSRF_ALLOWED_HOSTS "${current},itsaplan.personal-cloud.ts.net"
  fi
  echo "kept existing secrets in $env_file"
fi

# The platform Caddy cannot complete a TLS handshake for a bare IP, so this
# stack serves its own HTTPS listener. Drop any earlier platform site.
if [[ -f "$site" ]]; then
  rm -f "$site"
  docker exec caddy caddy reload --config /etc/caddy/Caddyfile
fi

mkdir -p "$remote/certs"
if [[ ! -f "$remote/certs/cert.pem" || ! -f "$remote/certs/key.pem" ]]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -sha256 -days 825 -nodes \
    -keyout "$remote/certs/key.pem" \
    -out "$remote/certs/cert.pem" \
    -subj "/CN=${tls_ip}" \
    -addext "subjectAltName=IP:${tls_ip}"
  chmod 600 "$remote/certs/key.pem"
  chmod 644 "$remote/certs/cert.pem"
  echo "wrote TLS certificate for ${tls_ip}"
fi

cd "$remote"
docker compose -f compose.yaml --env-file .env build

# The old stack still publishes 8443. Stop it without deleting volumes.
if [[ -f "$old/compose.yaml" && -f "$old/.env" ]]; then
  docker compose -f "$old/compose.yaml" --env-file "$old/.env" down --remove-orphans || true
fi

docker compose -f compose.yaml --env-file .env up -d --remove-orphans --force-recreate
EOF

name_url="https://flightdeck.personal-cloud.ts.net"
echo "waiting for ${name_url}/login"
for i in $(seq 1 60); do
  if curl -kfsS --max-time 5 "$url/login" >/dev/null && curl -kfsS --max-time 5 "$url/api/" >/dev/null && curl -fsS --max-time 5 "$name_url/login" >/dev/null && curl -fsS --max-time 5 "$name_url/api/" >/dev/null; then
    echo "up  $name_url"
    echo "up  $url"
    exit 0
  fi
  sleep 5
done

echo "stack started, but $url did not become ready" >&2
ssh -o BatchMode=yes "$host" "docker compose -f '$remote/compose.yaml' --env-file '$remote/.env' ps"
exit 1
