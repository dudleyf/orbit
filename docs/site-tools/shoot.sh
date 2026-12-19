#!/bin/sh
# Re-shoots every screenshot and video on Orbit's website (docs/site/media) from the app's fixture preview, in dark and
# light, plus the Themes gallery: run it from the repository root after the UI changes, then look at the site
# (python3 -m http.server --directory docs/site) and commit what changed. Needs the repo's dependencies (pnpm install),
# Google Chrome (Playwright drives the installed one), ffmpeg and Python 3 with AVIF-enabled Pillow.
#
#   sh docs/site-tools/shoot.sh              shoot everything, then encode it into docs/site/media
#   sh docs/site-tools/shoot.sh --from DIR   encode an earlier shoot's raw frames (capture.mjs output) again
#
# Stills and gallery tiles are AVIF, 1800 wide
# (2x for the site's widest frame) and 1000 for tiles; the board also stays a palette PNG, which the README shows. Each
# still and tile also has a full-size copy in media/full (the 2x shot as taken), which a click on the site opens.
# Videos are H.264, 1440 wide, with an AVIF poster as wide: the frame the loop settles on (its last), except the home
# page's hero, whose poster is its first frame. A shot that only differs in a spinner frame or a clock is not
# worth a new blob in the public history: commit the ones that changed for real.
set -e
repo=$(cd "$(dirname "$0")/../.." && pwd)
tools="$repo/docs/site-tools"
media="$repo/docs/site/media"
port=${ORBIT_SITE_PORT:-5199}
themes='slate github-dark dracula nord tokyo-night catppuccin-mocha catppuccin-latte solarized-light ayu-light atom-one-light'
stills='board thread tasks agents sites sessions handoff appearance dot'
videos='drag-to-group composer shifts hero'

if ! python3 -c 'from PIL import features; import sys; sys.exit(not features.check("avif"))' 2>/dev/null; then
  echo "shoot.sh: Python 3 with AVIF-enabled Pillow is required" >&2
  exit 1
fi

if [ "$1" = "--from" ]; then
  raw="$2"
  [ -d "$raw" ] || { echo "shoot.sh: --from needs the folder of an earlier shoot" >&2; exit 1; }
else
  # Another server on the port would be shot instead of this checkout's UI.
  if curl -s -o /dev/null "http://127.0.0.1:$port/"; then echo "shoot.sh: port $port is in use; stop what serves it first" >&2; exit 1; fi
  raw=$(mktemp -d)
  echo "capturing into $raw"
  node "$tools/serve.mjs" "$repo" "$port" &
  server=$!
  trap 'kill "$server" 2>/dev/null' EXIT
  export ORBIT_SITE_PORT="$port"
  # Waits on the server process, not a clock: ready once it answers, failed at once if it exits.
  until curl -sf "http://127.0.0.1:$port/" >/dev/null; do
    kill -0 "$server" 2>/dev/null || { echo "shoot.sh: the preview server exited before it was ready" >&2; exit 1; }
    sleep 1
  done
  node "$tools/capture.mjs" "$repo" "$raw" default dark
  node "$tools/capture.mjs" "$repo" "$raw" light light
  for t in $themes; do
    node "$tools/capture.mjs" "$repo" "$raw/themes" "$t" "$t" board
  done
fi

publish() { # <out> <command...>: runs the command with a temporary file beside <out> as its last argument, then renames it
  # A failed step leaves the published file as it was; its chatter is kept in a log shown only when it fails. Unique per
  # call and beside the destination, so the rename is atomic and two shoots at once never share a file.
  out=$1
  shift
  tmp=$(mktemp "$out.XXXXXX")
  if "$@" "$tmp" 2>"$tmp.log" && [ -s "$tmp" ]; then
    chmod 644 "$tmp" # mktemp makes it owner-only; the published file is readable like any other
    mv "$tmp" "$out"
    rm -f "$tmp.log"
  else
    echo "shoot.sh: could not write $out:" >&2
    cat "$tmp.log" >&2
    rm -f "$tmp" "$tmp.log"
    exit 1
  fi
}
avif() { # <in> <out> <width> [quality]
  publish "$2" python3 -c '
import sys
from PIL import Image

source, width, quality, output = sys.argv[1:]
with Image.open(source) as image:
    image = image.convert("RGB")
    if width != "iw" and int(width) != image.width:
        target_width = int(width)
        target_height = round(image.height * target_width / image.width)
        image = image.resize((target_width, target_height), Image.Resampling.LANCZOS)
    image.save(output, format="AVIF", quality=int(quality), speed=8)
' "$1" "$3" "${4:-70}"
}
png() { # <in> <out> <width>: a palette PNG, for the README
  publish "$2" ffmpeg -loglevel error -y -i "$1" -vf "scale=$3:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];[b][p]paletteuse=dither=none" -f image2 -update 1 -c:v png
}
# Validate all inputs before replacing media. A partial capture can otherwise leave old scenes on the site.
missing=''
check_raw() {
  [ -s "$raw/$1" ] || missing="$missing $1"
}
for m in dark light; do
  for n in $stills cost shift-brief; do check_raw "$n-$m.png"; done
  for v in $videos; do
    check_raw "$v-$m.mp4"
    check_raw "$v-$m-poster.png"
  done
done
for t in $themes; do check_raw "themes/board-$t.png"; done
[ -z "$missing" ] || { echo "shoot.sh: $raw lacks$missing; shoot again without --from" >&2; exit 1; }
mkdir -p "$media/themes" "$media/full/themes"
# The cost crop is shown at its full resolution already, so it has no full-size copy.
for n in $stills; do
  for m in dark light; do
    avif "$raw/$n-$m.png" "$media/$n-$m.avif" 1800
    avif "$raw/$n-$m.png" "$media/full/$n-$m.avif" iw 67
  done
done
for m in dark light; do
  png "$raw/board-$m.png" "$media/board-$m.png" 1800
  avif "$raw/cost-$m.png" "$media/cost-$m.avif" 1060
  # The morning brief is a crop of the page's left column, shown at the width it was taken.
  avif "$raw/shift-brief-$m.png" "$media/shift-brief-$m.avif" iw
  cp "$media/shift-brief-$m.avif" "$media/full/shift-brief-$m.avif"
  for v in $videos; do
    publish "$media/$v-$m.mp4" cp "$raw/$v-$m.mp4"
    avif "$raw/$v-$m-poster.png" "$media/$v-$m-poster.avif" 1440 65
  done
done
avif "$raw/board-dark.png" "$media/themes/default.avif" 1000
avif "$raw/board-light.png" "$media/themes/light.avif" 1000
cp "$media/full/board-dark.avif" "$media/full/themes/default.avif"
cp "$media/full/board-light.avif" "$media/full/themes/light.avif"
for t in $themes; do
  f="$raw/themes/board-$t.png"
  avif "$f" "$media/themes/$t.avif" 1000
  avif "$f" "$media/full/themes/$t.avif" iw 67
done
echo "encoded into $media (raw shots kept in $raw for --from)"
