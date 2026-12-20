#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

manifest="crates/dsp-kernel/Cargo.toml"
out_dir="frontend/src/audio/wasm"
out_file="${out_dir}/dsp_kernel.wasm"

mkdir -p "$out_dir"

if ! rustup target list --installed | grep -qx "wasm32-unknown-unknown"; then
  rustup target add wasm32-unknown-unknown
fi

if [[ "${1:-}" == "--lint" ]]; then
  cargo fmt --manifest-path "$manifest" -- --check
  cargo clippy --manifest-path "$manifest" --all-targets -- -D warnings -W clippy::cognitive_complexity
  RUSTFLAGS="-C target-feature=+simd128" cargo clippy \
    --manifest-path "$manifest" \
    --target wasm32-unknown-unknown \
    --release -- -D warnings -W clippy::cognitive_complexity
  cargo test --manifest-path "$manifest"
fi

RUSTFLAGS="-C target-feature=+simd128 -C link-arg=--export-table -C link-arg=--growable-table" cargo build \
  --manifest-path "$manifest" \
  --target wasm32-unknown-unknown \
  --release

cp "crates/dsp-kernel/target/wasm32-unknown-unknown/release/dsp_kernel.wasm" "$out_file"
