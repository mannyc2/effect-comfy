#!/usr/bin/env bash
# Makes the typefaces in this folder from their sources. Needs curl, uv and bun.
#
# Usage: packages/effect-comfy/fonts/make.sh [folder to write them to]
#
# Inter is Google Fonts' build, which ComfyUI's editor uses too: only that one
# writes 1024x1024 with a multiplication sign. The contextual forms (`calt`) that
# do so stay in, and so do its raised colons and its arrows. Kerning is left out:
# it makes each file a third larger, an SVG with them too, and nobody sees it at
# these sizes.
#
# When a file gains or loses characters, bring src/draw/internal/coverage.ts up to
# date with what the last step prints.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="$(cd "${1:-${here}}" && pwd)"
work="$(mktemp -d)"
cd "${work}"

inter="https://raw.githubusercontent.com/google/fonts/dbfdcd6cf817c18d0ea706577a40d9c490f2d821/ofl/inter"
emoji="https://raw.githubusercontent.com/google/fonts/8b0a1d0f5983c89bc2b93f1b5fb55f9e252744b5/ofl/notoemoji"
dejavu="https://github.com/dejavu-fonts/dejavu-fonts/releases/download/version_2_37/dejavu-fonts-ttf-2.37.zip"
curl -fsSL -o upright.ttf "${inter}/Inter%5Bopsz%2Cwght%5D.ttf"
curl -fsSL -o italic.ttf "${inter}/Inter-Italic%5Bopsz%2Cwght%5D.ttf"
curl -fsSL -o emoji.ttf "${emoji}/NotoEmoji%5Bwght%5D.ttf"
curl -fsSL -o dejavu.zip "${dejavu}"
unzip -q dejavu.zip

tools() { uvx --quiet --from fonttools==4.69.1 "$@"; }

# Latin, Greek, Cyrillic and common symbols.
text="U+0020-02FF,U+0300-036F,U+0370-04FF,U+1E00-1EFF,U+2000-206F,U+2070-20BF,U+2100-214F,U+2150-23FF"
text="${text},U+2460-27BF,U+27C0-27FF,U+2900-297F,U+2B00-2BFF,U+FB01-FB02,U+FFFD"

# cut <source> <characters> <features> <name>
cut() {
  tools pyftsubset "$1" --unicodes="$2" --layout-features="$3" --no-hinting --desubroutinize \
    --name-IDs='*' --notdef-outline --output-file="${out}/$4.ttf"
}

# weighed <source> <weight> <name>: Inter at the optical size of small text
weighed() {
  tools fonttools varLib.instancer "$1" opsz=14 "wght=$2" --static --no-recalc-timestamp -q -o "$3.ttf"
  cut "$3.ttf" "${text}" "calt,ccmp" "$3"
}

weighed upright.ttf 400 inter-400
weighed upright.ttf 500 inter-500
weighed upright.ttf 700 inter-700
weighed italic.ttf 400 inter-400-italic
weighed italic.ttf 700 inter-700-italic
cut dejavu-fonts-ttf-2.37/ttf/DejaVuSansMono.ttf "${text}" "" dejavu-sans-mono

# Single emoji: none of the ones made of several.
cat > emoji.ts <<'TS'
const isEmoji = (code: number) => {
  const text = String.fromCodePoint(code)
  return /\p{Emoji}/u.test(text) || (code >= 0x1f000 && /\p{Extended_Pictographic}/u.test(text))
}
const codes = Array.from({ length: 0x1fb00 - 0x203c }, (_, index) => 0x203c + index)
console.log(codes.filter((code) => isEmoji(code)).map((code) => `U+${code.toString(16)}`).join(","))
TS
tools fonttools varLib.instancer emoji.ttf wght=500 --static --no-recalc-timestamp -q -o noto-emoji.ttf
cut noto-emoji.ttf "$(bun emoji.ts)" "" noto-emoji

# What coverage.ts holds: the symbols one of the two text faces has and the
# other lacks. A stretch goes on over characters that neither has.
cat > coverage.py <<'PY'
import sys
import unicodedata
from fontTools.ttLib import TTFont

sans, mono = (set(TTFont(f"{sys.argv[1]}/{name}.ttf").getBestCmap()) for name in ("inter-400", "dejavu-sans-mono"))

def only(has, lacks):
    stretches = []
    open_ = False
    for code in range(0x2000, 0x2C00):
        if code in has - lacks and unicodedata.category(chr(code)) != "Cf":
            stretches[-1:] = [(stretches[-1][0], code)] if open_ else [*stretches[-1:], (code, code)]
            open_ = True
        elif code in lacks:
            open_ = False
    return "".join(f"\\\\u{{{a:x}}}" if a == b else f"\\\\u{{{a:x}}}-\\\\u{{{b:x}}}" for a, b in stretches)

print("onlyMono:", only(mono, sans))
print("onlySans:", only(sans, mono))
PY
uv run --quiet --no-project --with fonttools==4.69.1 python coverage.py "${out}"
