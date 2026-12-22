#!/usr/bin/env bash
set -euo pipefail
# Model assets only; the operator installs the native Tesseract 5.5.4+ executable separately.
root="$(cd "$(dirname "$0")/.." && pwd)/.ocr-runtime/tessdata_best"
mkdir -p "$root"
commit=e12c65a915945e4c28e237a9b52bc4a8f39a0cec
fetch_model() {
  local lang="$1" sha="$2" path="$root/$1.traineddata"
  if ! printf '%s  %s\n' "$sha" "$path" | sha256sum --check --status; then
    curl --fail --location --retry 2 --output "$path.part" \
      "https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/$commit/$lang.traineddata"
    printf '%s  %s\n' "$sha" "$path.part" | sha256sum --check
    mv -- "$path.part" "$path"
  fi
}
fetch_model eng 8280aed0782fe27257a68ea10fe7ef324ca0f8d85bd2fd145d1c2b560bcb66ba
fetch_model hin bd2e65a2184af08a167b0be2439e91fa5edbc4394399ca2f692b843ae26e78d6
printf 'Pinned OCR models prepared at %s\n' "$root"

