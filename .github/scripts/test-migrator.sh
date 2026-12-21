#!/usr/bin/env bash
set -euo pipefail
fixture_dir=$(mktemp -d)
trap 'rm -rf "$fixture_dir"' EXIT
export fixture_dir GITHUB_STEP_SUMMARY="$fixture_dir/summary" CLOUD_RUN_TOKEN=fixture
export GCP_PROJECT=example CLOUD_RUN_REGION=europe-west4 BUNDLE
BUNDLE=$(bash deploy/migrator/bundle.sh)
export JOB="projects/example/locations/europe-west4/jobs/tireshop-migrator"
export OPERATION="projects/123/locations/europe-west4/operations/123-abc"
curl() {
  local url=$7
  [[ "$*" != *fixture* && "$(cat)" == 'Authorization: Bearer fixture' ]] || return 1
  case "$url" in
    "https://run.googleapis.com/v2/$JOB")
      if [[ -f "$fixture_dir/reconciling" ]]; then
        echo '{"reconciling":true}'
        return
      fi
      jq -n --arg bundle "${APPROVED:-$BUNDLE}" '
        {etag:"approved",terminalCondition:{state:"CONDITION_SUCCEEDED"},
         template:{taskCount:1,template:{containers:[{
           image:("europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator@sha256:" + $bundle),
           env:[{name:"MIGRATION_BUNDLE",value:$bundle}]
         }]}}}' | jq "${SPEC:-.}" ;;
    "https://run.googleapis.com/v2/$JOB:run")
      [[ $# == 9 && "$8" == --json && "$9" == '{"etag":"approved"}' ]] || return 1
      echo run >> "$fixture_dir/requests"
      jq -n --arg name "$OPERATION" '{name:$name}' ;;
    "https://run.googleapis.com/v2/$OPERATION")
      jq -n --arg name "$OPERATION" --arg execution "$JOB/executions/tireshop-migrator-one" '
        {name:$name,done:true,response:{name:$execution,taskCount:1,succeededCount:1,completionTime:"now"}}' |
        jq "${MODIFY:-.}" ;;
    *) return 1 ;;
  esac
}
sleep() {
  case "$1" in
    5) ;;
    15) mv "$fixture_dir/reconciling" "$fixture_dir/ready" ;;
    *) exit 1 ;;
  esac
}
gh() {
  [[ "$*" == *"/git/ref/heads/main"* ]] || return 1
  echo "${MAIN_HEAD:-$GITHUB_SHA}"
}
export -f curl sleep gh
run() { bash .github/scripts/run-migrator.sh; }
run
grep -q tireshop-migrator-one "$GITHUB_STEP_SUMMARY"
if APPROVED=wrong run; then exit 1; fi
if APPROVED=$(printf '%064d' 1) run; then exit 1; fi
if SPEC='.template.template.containers[0].command=["/bin/bash"]' run; then exit 1; fi
if SPEC='.template.template.containers[0].image="demo:latest"' run; then exit 1; fi
[[ $(wc -l < "$fixture_dir/requests") == 1 ]]
for change in '.error={code:1}' '.response.succeededCount=0' '.name="unrelated"' 'del(.response.completionTime)'; do
  if MODIFY="$change" run; then exit 1; fi
done
[[ $(wc -l < "$GITHUB_STEP_SUMMARY") == 1 ]]
(
  export GITHUB_SHA GITHUB_REF=refs/heads/main GITHUB_REPOSITORY=example/shop RUNNER_TEMP="$fixture_dir"
  GITHUB_SHA=$(printf '%040d' 1)
  export MIGRATOR_WAIT_SECONDS=5
  touch "$fixture_dir/reconciling"
  run
  [[ -f "$fixture_dir/ready" ]]
  before=$(wc -l < "$fixture_dir/requests")
  if MAIN_HEAD=stale run; then exit 1; fi
  [[ $(wc -l < "$fixture_dir/requests") == "$before" ]]
)

# The production entrypoint runs only against this stub, with synthetic files.
printf 'synthetic' > "$fixture_dir/dummy"
export MIGRATION_PASSWORD_FILE="$fixture_dir/dummy" PGSSLROOTCERT="$fixture_dir/dummy"
cat > "$fixture_dir/psql" <<'SH'
#!/usr/bin/env bash
set -eu
[[ "$PGSSLMODE" == verify-full && "$PGUSER" == defaultdb_migration_login ]]
jq -cn --arg cmd "$MIGRATION_COMMAND" --arg service "$MIGRATION_SERVICE" \
  --argjson targets "$MIGRATION_TARGETS" '{cmd:$cmd,service:$service,targets:$targets}' > "$fixture_dir/args"
touch "$MIGRATION_SUCCESS"
SH
chmod +x "$fixture_dir/psql"
ln -s /bin/false "$fixture_dir/goose"
manual() { PATH="$fixture_dir:$PATH" bash scripts/aiven-migrate.sh "$@"; }
manual check
jq -e '.cmd=="check" and .service==""' "$fixture_dir/args" >/dev/null
manual up-to
jq -e --slurpfile policy deploy/environments/production.json \
  '.cmd=="up-to" and .targets==$policy[0].migrations and .service==""' "$fixture_dir/args" >/dev/null
manual up-to 1 2 1
jq -e '.targets=={catalog:1,requests:2,exchange:1}' "$fixture_dir/args" >/dev/null
manual version
jq -e '.cmd=="version" and .service==""' "$fixture_dir/args" >/dev/null
manual status exchange
jq -e '.cmd=="status" and .service=="exchange"' "$fixture_dir/args" >/dev/null
if manual down || manual up-to 1 2 || manual up-to 1 1 99999 || manual status bogus; then exit 1; fi
echo 'PASS: approved Job, no overrides, completion gate, migration targets'
