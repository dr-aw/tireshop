#!/usr/bin/env bash
# Exercise preflight and uploads against a local imitation of Object Storage.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export RUNNER_TEMP="$fixture" GITHUB_ENV="$fixture/env" GITHUB_OUTPUT="$fixture/output"
export SITE_ORIGIN=https://shop.invalid BUCKET=fixture VITE_MEDIA_BASE_URL=''
export STOREFRONT_INPUTS=inputs-v2 FORCE_BUILD=false CHECK_INTEGRITY=true
mkdir -p "$fixture/bin" "$fixture/bucket" "$fixture/frontend"
ln -s "$PWD/scripts" "$fixture/scripts"
cp VERSION "$fixture/"
cd "$fixture"
cat > bin/aws <<'SH'
#!/usr/bin/env bash
set -euo pipefail
shopt -s globstar nullglob dotglob
case "$1 $2" in
  's3api list-objects-v2')
    if [[ " $* " == *' --prefix publication.json '* ]]; then
      if [[ -f bucket/publication.json ]]; then echo publication.json; else echo None; fi
      exit 0
    fi
    [[ " $* " == *' --output json '* && " $* " != *' --no-paginate '* ]]
    echo list >> lists
    [[ -z "${FAIL_LIST:-}" ]]
    for object in bucket/**/*; do
      [[ -f "$object" && "$object" != "${HIDE_OBJECT:-}" ]] || continue
      read -r etag _ < <(sha256sum "$object")
      jq -nc --arg key "${object#bucket/}" --arg etag "$etag" --argjson size "$(stat -c '%s' "$object")" \
        '{key:$key,etag:$etag,size:$size}'
    done | jq -s .
    exit 0
    ;;
  's3 rm') rm -f "bucket/${3#s3://fixture/}"; exit 0 ;;
  's3 cp'|'s3 sync') ;;
  *) exit 1 ;;
esac
operation=$2
from=$3
to="bucket/${4#s3://fixture/}"
shift 4
if [[ "$from" == s3://fixture/* ]]; then
  cp "bucket/${from#s3://fixture/}" "${to#bucket/}"
elif [[ "$from" == - ]]; then
  cat > "$to"
elif [[ -f "$from" ]]; then
  cp "$from" "$to"
else
  included() {
    local key=$1 yes=true
    shift
    while (( $# )); do
      case "$1" in
        --exclude|--include)
          # Match patterns as the AWS CLI does for recursive transfers.
          if [[ "$key" == $2 ]]; then
            if [[ "$1" == --include ]]; then yes=true; else yes=false; fi
          fi
          shift
          ;;
      esac
      shift
    done
    [[ "$yes" == true ]]
  }
  for file in "$from"**/*; do
    key=${file#"$from"}
    [[ -f "$file" ]] && included "$key" "$@" || continue
    remote="$to$key"
    if [[ "$operation" == sync && -f "$remote" && ( " $* " == *' --size-only '* || ! "$file" -nt "$remote" ) &&
      $(stat -c '%s' "$file") == "$(stat -c '%s' "$remote")" ]]; then
      continue
    fi
    mkdir -p "$(dirname "$remote")"
    cp "$file" "$remote"
  done
  if [[ " $* " == *' --delete '* ]]; then
    for remote in "$to"**/*; do
      key=${remote#"$to"}
      if [[ -f "$remote" && ! -e "$from$key" ]] && included "$key" "$@"; then
        rm "$remote"
      fi
    done
  fi
fi
SH
cat > bin/curl <<'SH'
#!/usr/bin/env bash
cp catalog.json "${!#}"
SH
chmod +x bin/*
export PATH="$fixture/bin:$PATH"

snapshot() {
  version=$(printf '%064d' "$1")
  jq -n --arg version "$version" '{version:$version,materials:[]}' > catalog.json
}
render() {
  local incremental=$1
  rm -rf frontend/dist
  mkdir -p frontend/dist
  jq -n --arg release "$(<VERSION)" --arg v "$version" --arg i "$STOREFRONT_INPUTS" --arg o "$SITE_ORIGIN" \
    --argjson incremental "$incremental" '{
      schema_version:2,release:$release,snapshot:$v,build_inputs:$i,code:"fixture",origin:$o,
      media:"",templates:{store:"store",info:"info"},incremental:$incremental,
      fingerprints:{"index.html":"page","sitemap.xml":"sitemap"}
    }' > frontend/dist/publication.json
  printf 'new map' > frontend/dist/sitemap.xml
  if [[ "$incremental" == false ]]; then
    mkdir -p frontend/dist/{assets,blog/old}
    printf 'correct' > frontend/dist/index.html
    printf 'script' > frontend/dist/assets/app.js
    printf 'old article' > frontend/dist/blog/old/index.html
    jq '.fingerprints["blog/old/index.html"]="article"' frontend/dist/publication.json > marker.json
    mv marker.json frontend/dist/publication.json
  fi
}
check() {
  local expected=$1 list_count=$2
  : > "$GITHUB_OUTPUT"
  : > "$GITHUB_ENV"
  : > lists
  bash scripts/storefront-preflight.sh
  [[ $(wc -l < lists) -eq "$list_count" ]]
  case "$expected" in
    skip) [[ $(cat "$GITHUB_OUTPUT") == build=false && ! -s "$GITHUB_ENV" ]] ;;
    full) [[ $(cat "$GITHUB_OUTPUT") == $'build=true\nincremental=false' ]] &&
      ! grep -q '^SSG_PREVIOUS_PUBLICATION=' "$GITHUB_ENV" ;;
    incremental) [[ $(cat "$GITHUB_OUTPUT") == $'build=true\nincremental=true' ]] &&
      grep -Fxq "SSG_PREVIOUS_PUBLICATION=$fixture/previous.json" "$GITHUB_ENV" ;;
  esac
}
publish() {
  : > lists
  bash scripts/storefront-upload.sh
  [[ $(wc -l < lists) -eq 1 ]]
}

snapshot 1
check full 0
render false
publish
cp bucket/publication.json compatible.json
check skip 1
CHECK_INTEGRITY=false check skip 0
FORCE_BUILD=true check full 0
for change in 'del(.release)' '.release="old"' '.schema_version=1' '.build_inputs="old"' '.origin="old"' '.media="old"' \
  'del(.templates)' 'del(.objects)' 'del(.objects["sitemap.xml"])' '.objects["assets/app.js"].etag=null' '{pending:true}'; do
  jq "$change" compatible.json > bucket/publication.json
  check full 0
done
cp compatible.json bucket/publication.json
rm bucket/assets/app.js
check full 1
publish
cmp frontend/dist/assets/app.js bucket/assets/app.js
check skip 1

printf 'corrupt' > bucket/index.html
touch -r frontend/dist/index.html bucket/index.html
check full 1
publish
cmp frontend/dist/index.html bucket/index.html
echo 'untracked object' > bucket/leftover.js
check skip 1

if FAIL_LIST=1 bash scripts/storefront-preflight.sh; then
  echo 'Preflight accepted a failed listing' >&2
  exit 1
fi
snapshot 2
check incremental 1
render true
echo 'broken' > bucket/assets/app.js
SSG_PREVIOUS_PUBLICATION="$fixture/previous.json" publish
[[ ! -e bucket/blog/old/index.html ]]
jq -e '.objects | keys == ["assets/app.js","index.html","sitemap.xml"]' bucket/publication.json >/dev/null
cmp frontend/dist/sitemap.xml bucket/sitemap.xml
CHECK_INTEGRITY=false check skip 0
check full 1
render false
if FAIL_LIST=1 bash scripts/storefront-upload.sh; then
  echo 'Upload accepted a failed listing' >&2
  exit 1
fi
jq -e '.pending == true' bucket/publication.json >/dev/null
check full 0
if HIDE_OBJECT=bucket/index.html bash scripts/storefront-upload.sh; then
  echo 'Upload accepted an incomplete listing' >&2
  exit 1
fi
jq -e '.pending == true' bucket/publication.json >/dev/null
publish
check skip 1
echo 'PASS: storefront audit, incremental publishing, full recovery and storage errors'
