#!/bin/sh
# Builds the Apple Intelligence helper on a Mac (Apple silicon, Xcode 26 or later) and prints what Panes pins:
# the sha256 and size for APPLE_HELPER in src/shared/ai/apple.ts.
#
#   ./build.sh            -> dist/panes-apple-ai-v<version>
set -eu
cd "$(dirname "$0")"
VERSION=1 # keep in step with APPLE_HELPER.version
swift build -c release --arch arm64
mkdir -p dist
OUT="dist/panes-apple-ai-v$VERSION"
cp .build/arm64-apple-macosx/release/panes-apple-ai "$OUT"
strip -x "$OUT"
# Apple silicon runs only signed code: an ad hoc signature (strip invalidated the linker's)
codesign --force --sign - "$OUT"
echo "file:   $OUT"
echo "sha256: $(shasum -a 256 "$OUT" | cut -d' ' -f1)"
echo "size:   $(stat -f%z "$OUT")"
"$OUT" --check
