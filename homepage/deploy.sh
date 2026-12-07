#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
export CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-8847960d2258c84a600479efe2186da1}"
: "${CLOUDFLARE_API_TOKEN:?Set the Cloudflare Pages API token}"
: "${CLOUDFLARE_PAGES_PROJECT_NAME:?Set the Retro Pages project name}"
if [[ ! -s site/index.html ]]; then
  echo 'Build the homepage with npm run build:homepage first.' >&2
  exit 1
fi

exec npx --yes wrangler@4.171.0 pages deploy site \
  --project-name="$CLOUDFLARE_PAGES_PROJECT_NAME" \
  --branch="${CLOUDFLARE_PAGES_BRANCH:-${GITHUB_REF_NAME:-main}}"
