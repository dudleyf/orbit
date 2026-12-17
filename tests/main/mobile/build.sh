#!/bin/bash
# Use a throwaway, checksum-verified copy of the pinned upstream package.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:?Pass an absolute temporary build directory}"
mkdir -p "$out/include"
cd "$out"
case "$out" in /*)  ;; *) echo "Build directory must be absolute" >&2; exit 1 ;; esac
src="$(go mod download -json github.com/tailscale/tailcat@v0.8.0 | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).Dir')"
if [ ! -d tc ]; then
  cp -R "$src" tc
  chmod -R u+w tc
  chmod +x tc/swift/script/clangwrap-ios.sh
fi
cd tc
cp cmd/libtailcat/tailcat.h swift/include/module.modulemap "$out/include/"
export CGO_ENABLED=1
tags="$(cat build-tags.txt)"
CGO_CFLAGS=-mmacosx-version-min=14.0 CGO_LDFLAGS=-mmacosx-version-min=14.0 MACOSX_DEPLOYMENT_TARGET=14.0 go build -buildmode=c-archive -tags "$tags" -ldflags "-s -w" -o "$out/mac.a" ./cmd/libtailcat
go test -c -tags ts_omit_portmapper,ts_omit_captiveportal -o "$out/gateway" "$here/transport_test.go"
common=(-swift-version 6 -parse-as-library -I "$out/include" swift/Sources/TailcatKit/*.swift "$here/Phone.swift" -framework CoreFoundation -framework Security -lresolv)
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" "$out/mac.a" "$here/Driver.swift" -o "$out/phone"
make -s -C swift ios
xcrun --sdk iphoneos swiftc -sdk "$(xcrun --sdk iphoneos --show-sdk-path)" -target arm64-apple-ios17.0 "${common[@]}" "$here/Demo.swift" swift/build/libtailcat_ios.a -o "$out/phone-ios"
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" "$here/Demo.swift" "$out/mac.a" -o "$out/companion"
