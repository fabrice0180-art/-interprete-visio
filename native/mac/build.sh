#!/bin/bash
# Compile l'assistant son du Mac en binaire universel (Intel + puce M).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
swiftc -O -target arm64-apple-macos13.0 -o build/sysaudio-arm64 sysaudio.swift
swiftc -O -target x86_64-apple-macos13.0 -o build/sysaudio-x86_64 sysaudio.swift
lipo -create -output build/sysaudio build/sysaudio-arm64 build/sysaudio-x86_64
rm build/sysaudio-arm64 build/sysaudio-x86_64
codesign --force --sign - build/sysaudio
lipo -archs build/sysaudio
