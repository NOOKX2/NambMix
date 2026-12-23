#!/bin/sh
# Builds the macOS system-audio tap helper as a universal binary.
set -e
cd "$(dirname "$0")/.."
[ "$(uname)" = "Darwin" ] || { echo "skip native build (not macOS)"; exit 0; }
mkdir -p build/native
swiftc -O -target arm64-apple-macos14.2 native/mac/nambmix-tap.swift -o build/native/nambmix-tap-arm64
swiftc -O -target x86_64-apple-macos14.2 native/mac/nambmix-tap.swift -o build/native/nambmix-tap-x64
lipo -create build/native/nambmix-tap-arm64 build/native/nambmix-tap-x64 -output build/native/nambmix-tap
rm build/native/nambmix-tap-arm64 build/native/nambmix-tap-x64
codesign --force --sign - build/native/nambmix-tap
echo "built build/native/nambmix-tap"
