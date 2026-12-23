#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
pnpm --dir frontend install --frozen-lockfile
make ci
cargo lambda build --release --manifest-path backend/Cargo.toml --bin voltaflora-api --bin voltaflora-render
terraform -chdir=infrastructure/terraform init -reconfigure \
  -backend-config="bucket=${STATE_BUCKET:-tfstate-559098897826}"
terraform -chdir=infrastructure/terraform apply
