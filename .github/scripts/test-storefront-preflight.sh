#!/usr/bin/env bash
# Exercise the publisher's skip and tool-selection decisions without cloud access.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export RUNNER_TEMP="$fixture" GITHUB_ENV="$fixture/env" GITHUB_OUTPUT="$fixture/output"
export SITE_ORIGIN=https://shop.invalid BUCKET=fixture VITE_MEDIA_BASE_URL=''
export STOREFRONT_INPUTS=inputs-v2 FORCE_BUILD=false
mkdir "$fixture/bin"
cat > "$fixture/bin/aws" <<'SH'
#!/usr/bin/env bash
set -eu
case "$1 $2" in
  's3api list-objects-v2') if [[ -f "$RUNNER_TEMP/marker" ]]; then echo publication.json; else echo None; fi ;;
  's3 cp') cp "$RUNNER_TEMP/marker" "$4" ;;
  *) exit 1 ;;
esac
SH
cat > "$fixture/bin/curl" <<'SH'
#!/usr/bin/env bash
cp "$RUNNER_TEMP/catalog" "${!#}"
SH
chmod +x "$fixture/bin/"*
export PATH="$fixture/bin:$PATH"
version=$(printf '%064d' 1)
jq -n --arg version "$version" '{version:$version,materials:[]}' > "$fixture/catalog"
jq -n --arg release "$(<VERSION)" --arg v "$version" --arg i "$STOREFRONT_INPUTS" --arg o "$SITE_ORIGIN" '{
  schema_version:2,release:$release,snapshot:$v,build_inputs:$i,code:"earlier-commit",origin:$o,
  media:"",templates:{store:"store",info:"info"},fingerprints:{}
}' > "$fixture/compatible"
check() {
  local expected=$1
  : > "$GITHUB_OUTPUT"
  : > "$GITHUB_ENV"
  bash scripts/storefront-preflight.sh
  case "$expected" in
    skip) [[ $(cat "$GITHUB_OUTPUT") == build=false && ! -s "$GITHUB_ENV" ]] ;;
    full) [[ $(cat "$GITHUB_OUTPUT") == $'build=true\nincremental=false' ]] &&
      ! grep -q '^SSG_PREVIOUS_PUBLICATION=' "$GITHUB_ENV" ;;
    incremental) [[ $(cat "$GITHUB_OUTPUT") == $'build=true\nincremental=true' ]] &&
      grep -Fxq "SSG_PREVIOUS_PUBLICATION=$fixture/previous.json" "$GITHUB_ENV" ;;
  esac
}
check full
cp "$fixture/compatible" "$fixture/marker"
check skip
FORCE_BUILD=true check full
for change in 'del(.release)' '.release="old"' '.schema_version=1' '.build_inputs="old"' '.origin="old"' '.media="old"' 'del(.templates)' '{pending:true}'; do
  jq "$change" "$fixture/compatible" > "$fixture/marker"
  check full
done
jq '.snapshot="older"' "$fixture/compatible" > "$fixture/marker"
check incremental
echo 'PASS: storefront skip, incremental render, forced render and full recovery'
