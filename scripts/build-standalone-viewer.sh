#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VIEWER_DIR="$ROOT_DIR/clients/viewer"
WASM_PKG_DIR="$VIEWER_DIR/src/wasm-pkg"
WASM_TARGET="$ROOT_DIR/target/wasm32-unknown-unknown/wasm-release/bimbo_wasm.wasm"

if ! command -v wasm-bindgen >/dev/null 2>&1; then
  echo "error: wasm-bindgen CLI not found. Install with: cargo install --locked wasm-bindgen-cli --version 0.2.130" >&2
  exit 1
fi

echo "==> Building bimbo-wasm (wasm32-unknown-unknown, wasm-release)..."
(
  cd "$ROOT_DIR"
  RUSTFLAGS='--cfg getrandom_backend="wasm_js"' \
    cargo build -p bimbo-wasm --target wasm32-unknown-unknown --profile wasm-release
)

echo "==> Generating JS glue with wasm-bindgen..."
rm -rf "$WASM_PKG_DIR"
mkdir -p "$WASM_PKG_DIR"
wasm-bindgen \
  --target web \
  --no-typescript \
  --out-dir "$WASM_PKG_DIR" \
  "$WASM_TARGET"

echo "==> Building single-file standalone viewer template..."
(
  cd "$VIEWER_DIR"
  pnpm run build:standalone
)

OUT_TEMPLATE="$VIEWER_DIR/dist-standalone/bimbo-standalone.template.html"
echo "==> Done: $OUT_TEMPLATE ($(du -h "$OUT_TEMPLATE" | awk '{print $1}'))"
