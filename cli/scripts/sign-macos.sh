#!/bin/sh
# Signs a compiled macOS CLI binary again, ad hoc, and checks the signature.
#
# `bun build --compile` writes its payload into the executable after the
# linker signed it, so the ad-hoc signature no longer matches the pages. Older
# macOS let that run; macOS 27 kills it at launch (SIGKILL, "Code Signature
# Invalid"), as it did with v1.35.0's darwin-arm64 binary. Running the binary
# on a runner is no check: macos-26 ran it fine.
#
# Run on macOS (codesign), before the checksum is computed, so SHA256SUMS
# hashes the signed bytes.
#
#   cli/scripts/sign-macos.sh cli/dist/subwave-darwin-arm64
set -eu

bin="${1:?usage: sign-macos.sh <binary>}"
codesign --force --sign - "$bin"
codesign --verify --strict --verbose=2 "$bin"
