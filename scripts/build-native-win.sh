#!/bin/sh
# Builds the Windows system-audio tap helper (WASAPI Process Loopback).
set -e
cd "$(dirname "$0")/.."
mkdir -p build/native

if [ "$(uname)" = "Darwin" ] || [ "$(uname)" = "Linux" ]; then
  TARGET="x86_64-pc-windows-gnu"
  (cd native/win && cargo build --release --target "$TARGET")
  BIN_PATH=$(cd native/win && cargo metadata --format-version 1 --no-deps | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.target_directory)")/"$TARGET/release/nambmix-tap.exe"
else
  (cd native/win && cargo build --release)
  BIN_PATH=$(cd native/win && cargo metadata --format-version 1 --no-deps | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.target_directory)")/"release/nambmix-tap.exe"
fi

cp "$BIN_PATH" build/native/nambmix-tap.exe
echo "built build/native/nambmix-tap.exe"
