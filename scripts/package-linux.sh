#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "${LMX_ROOT:-$(dirname "$0")/..}" && pwd)"
OUT="${LMX_OUT:-$ROOT/release}"
ELECTRON_VERSION=45.4.1
ELECTRON_ZIP="electron-v$ELECTRON_VERSION-linux-x64.zip"
ELECTRON_SHA256=e1d077c7a087d7e344350ea0c5cd2b7dc5af3d9bf7979474f38e0fc1a560b875
NAME=LocalMaxxer-linux-x64.tar.gz

[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || { echo "Run this on x86_64 Linux." >&2; exit 1; }
version=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$ROOT/app/package.json" | head -1)
echo "Packaging LocalMaxxer $version for Linux x64"

if [ -z "${LMX_SKIP_BUILD:-}" ]; then
  (cd "$ROOT/app" && npm ci --ignore-scripts && npm run build)
  if [ -z "${LMX_GLSLANG:-}" ]; then LMX_GLSLANG="$(command -v glslang || command -v glslangValidator || true)"; export LMX_GLSLANG; fi
  [ -n "$LMX_GLSLANG" ] || { echo "glslang not found: install it or set LMX_GLSLANG" >&2; exit 1; }
  (cd "$ROOT/engine" && RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=~ --remap-path-prefix=$ROOT=." cargo build --release)
fi
engine="$ROOT/engine/target/release/lmx-engine"
[ -x "$engine" ] || { echo "Engine not built at $engine" >&2; exit 1; }
[ -f "$ROOT/app/dist/main/main.js" ] || { echo "App not built (app/dist missing)" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if [ -n "${LMX_ELECTRON_ZIP:-}" ]; then
  cp "$LMX_ELECTRON_ZIP" "$work/$ELECTRON_ZIP"
else
  curl -fsSL "https://github.com/electron/electron/releases/download/v$ELECTRON_VERSION/$ELECTRON_ZIP" -o "$work/$ELECTRON_ZIP"
fi
echo "$ELECTRON_SHA256  $work/$ELECTRON_ZIP" | sha256sum -c --quiet - || { echo "Electron download failed its checksum" >&2; exit 1; }

stage="$work/LocalMaxxer"
mkdir -p "$stage"
(cd "$stage" && unzip -q "$work/$ELECTRON_ZIP")
mv "$stage/electron" "$stage/localmaxxer"
rm -f "$stage/resources/default_app.asar"

app="$stage/resources/app"
mkdir -p "$app" "$stage/resources/engine"
node -e '
  const p = require(process.argv[1]);
  const keep = ["name", "productName", "version", "description", "author", "license", "main", "desktopName", "updateRepo"];
  const o = {}; for (const k of keep) if (p[k] !== undefined) o[k] = p[k];
  require("fs").writeFileSync(process.argv[2], JSON.stringify(o, null, 2) + "\n");
' "$ROOT/app/package.json" "$app/package.json"
cp -r "$ROOT/app/dist" "$ROOT/app/ui" "$ROOT/app/assets" "$app/"
cp "$engine" "$stage/resources/engine/lmx-engine"
strip "$stage/resources/engine/lmx-engine" 2>/dev/null || true
chmod 755 "$stage/localmaxxer" "$stage/resources/engine/lmx-engine"
[ -f "$ROOT/uninstall.sh" ] && install -m 755 "$ROOT/uninstall.sh" "$stage/uninstall.sh"

mkdir -p "$OUT"
tar -C "$work" -czf "$OUT/$NAME" LocalMaxxer
(cd "$OUT" && sha256sum "$NAME" > "$NAME.sha256")
run=LocalMaxxer-linux-x64.run
bytes=$(wc -c <"$OUT/$NAME")
sum=$(cut -d' ' -f1 "$OUT/$NAME.sha256")
sed -e "s/^PAYLOAD_BYTES=0\$/PAYLOAD_BYTES=$bytes/" -e "s/^PAYLOAD_SHA256=\$/PAYLOAD_SHA256=$sum/" "$ROOT/install.sh" >"$OUT/$run"
grep -q "^PAYLOAD_BYTES=$bytes\$" "$OUT/$run" && grep -q "^PAYLOAD_SHA256=$sum\$" "$OUT/$run" || { echo "Could not build $run from install.sh" >&2; exit 1; }
cat "$OUT/$NAME" >>"$OUT/$run"
chmod 755 "$OUT/$run"
echo "Done: $OUT/$NAME ($(du -m "$OUT/$NAME" | cut -f1) MB) and $OUT/$run"
echo "SHA-256: $(cut -d' ' -f1 "$OUT/$NAME.sha256")"
echo "Upload $NAME, $NAME.sha256 and $run to the GitHub release tagged v$version."
