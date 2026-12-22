#!/usr/bin/env bash
# Disposable host simulation. Real mise and age, no Google or Docker access.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{repo/scripts,repo/deploy/backup,home}
cp deploy/backup/*.{sh,sql} "$fixture/repo/deploy/backup/"
cp deploy/backup/{main.tf,job.tf,.terraform.lock.hcl} "$fixture/repo/deploy/backup/"
sed '/^\[\[ ! -e \/.dockerenv /,+1d' deploy/backup/production.sh > "$fixture/repo/deploy/backup/production.sh"
cp -R migrations "$fixture/repo/"
cp mise.toml mise.lock mise.backup.toml mise.backup.lock "$fixture/repo/"
cp scripts/aiven-backup-user.sh "$fixture/repo/scripts/"
pg_version=$(mise config get --file mise.backup.toml tools.postgres)
pg_installed=$(mise -E backup where "postgres@$pg_version")
sed '/^\[\[ ! -e \/.dockerenv /d' scripts/backup.sh > "$fixture/repo/scripts/backup.sh"
version=$(mise config get --file mise.toml tools.age)
installed=$(mise where "age@$version")
cd "$fixture/repo"
export HOME="$fixture/home"
export MISE_CONFIG_DIR="$HOME/config" MISE_STATE_DIR="$HOME/state" MISE_DATA_DIR="$HOME/data"
export MISE_ENV='' MISE_OFFLINE=1
unset DOCKER_HOST
mkdir -p "$MISE_CONFIG_DIR"
printf '[tools]\nage = "1.4"\npostgres = "17"\n' > "$MISE_CONFIG_DIR/config.toml"
mise trust --ignore ./mise.toml
gcloud() {
  [[ "${offline:-}" != yes ]] || exit 1
  case "$*" in
    'projects describe tireshop-513806 '*) echo 123 ;;
    'storage buckets describe gs://tireshop-migrator-123 '*)
      echo "${metadata:-123 True enforced True}" ;;
    'secrets versions describe latest --secret=tireshop-backup-password '*) echo "2 ${secret_state:-ENABLED}" ;;
    'secrets versions describe latest --secret=tireshop-ca '*) echo '1 ENABLED' ;;
    'auth configure-docker europe-west4-docker.pkg.dev --quiet') ;;
    'run jobs execute tireshop-backup '*)
      [[ "$*" == *--wait* && "$*" != *--args* ]] || exit 1
      echo 'tireshop-backup-new42'
      touch executed ;;
    'storage cp gs://tireshop-513806-aiven-backups/postgres/tireshop-backup-new42.age '*)
      [[ -e executed ]] || exit 1
      cp "$HOME/../original" "$4" ;;
    *--secret=tireshop-backup-password*)
      [[ "${broken:-}" != secret ]] || exit 1
      printf 'synthetic-password' ;;
    *--secret=tireshop-ca*) printf 'synthetic-cert' ;;
    *) exit 1 ;;
  esac
}
docker() {
  case "$1" in
    context) echo 'unix:///test' ;;
    info) ;;
    buildx) [[ "$*" == *'--platform linux/amd64'* && "$(cat)" == synthetic-build ]]; touch built ;;
    image) echo linux/amd64 ;;
    push) echo "test: digest: sha256:$(printf '%064d' 1) size: 200" ;;
    run)
      [[ "$*" != *synthetic* && "$*" == *'--log-driver none'* && "$*" != *'--mount'* ]] || exit 1
      if [[ "$*" == *'--network none'* ]]; then
        [[ "$(cat)" == synthetic-data ]] || exit 1
        if [[ "${broken:-}" == restore ]]; then
          echo 'synthetic private detail' >&2
          echo 'phase=grants reason=missing-role'
          exit 48
        fi
        if [[ "${broken:-}" == unexpected ]]; then
          echo 'synthetic private detail'
          exit 47
        fi
        if [[ "${broken:-}" == table ]]; then
          echo 'phase=table reason=sql table=catalog.products SQLSTATE=42P07 source=heap.c:1194'
          exit 47
        fi
        echo 'catalog=16 requests=12 exchange=1'
      else
        [[ "$*" == *'PGUSER=backup '* && "$*" != *'--role='* && "$*" != *'SET ROLE'* ]] || exit 1
        [[ "$(cat)" == $'synthetic-password\nsynthetic-cert' ]] || exit 1
        echo synthetic-data
        [[ "${broken:-}" != dump ]] || exit 1
      fi ;;
    *) exit 1 ;;
  esac
}
export -f docker gcloud
# A missing client with an ignored profile must fail before Google or Aiven.
if bash scripts/aiven-backup-user.sh client >"$fixture/client.log" 2>&1; then exit 1; fi
grep -q 'mise -E backup config ls' "$fixture/client.log"
grep -q 'mise skipped mise.toml' "$fixture/client.log"
grep -q 'mise trust ./mise.toml' "$fixture/client.log"
if grep -q 'No lockfile URL' "$fixture/client.log"; then exit 1; fi
# A symlink for the whole version would be a custom linked tool in mise.
mkdir -p "$MISE_DATA_DIR/installs/postgres/$pg_version"
ln -s "$pg_installed/bin" "$MISE_DATA_DIR/installs/postgres/$pg_version/bin"
[[ $(bash scripts/aiven-backup-user.sh client) == "psql (PostgreSQL) $pg_version" ]]
echo 'PASS: backup profile selects the pinned psql despite a global postgres version'
run_backup() { bash scripts/backup.sh "$@" >>"$fixture/log" 2>&1; }
# Missing version and ignored project must fail before fetching any credentials.
if run_backup create; then exit 1; fi
grep -q 'mise config ls' "$fixture/log"
grep -q 'mise skipped mise.toml' "$fixture/log"
if grep -q 'No lockfile URL' "$fixture/log"; then exit 1; fi
[[ ! -e "$HOME/.config/tireshop/backup.agekey" ]]
mkdir -p "$MISE_DATA_DIR/installs/age"
cp -R "$installed" "$MISE_DATA_DIR/installs/age/$version"
if broken=secret run_backup create; then exit 1; fi
grep -q 'tireshop-backup-password' "$fixture/log"
[[ -z $(find "$HOME/Backups/tireshop" -mindepth 1 -print -quit) ]]
run_backup create
echo 'PASS: only the backup password is accepted and a missing secret leaves no archive'
offline=yes run_backup verify
mise trust ./mise.toml
# Once trusted, both installs must resolve the project configs offline.
source deploy/backup/mise.sh
install_backup_tool "age@$version" ''
install_backup_tool "postgres@$pg_version" backup
[[ $(bash scripts/aiven-backup-user.sh client) == "psql (PostgreSQL) $pg_version" ]]
echo 'PASS: trusting the project enables locked installs for age and the backup profile'
offline=yes run_backup verify
echo 'PASS: project age version with a global range and an ignored or active project'
archives="$HOME/Backups/tireshop"
cp "$archives"/*.age "$fixture/original"
if broken=dump run_backup create; then exit 1; fi
[[ $(find "$archives" -mindepth 1 | wc -l) == 1 ]]
if broken=restore run_backup create; then exit 1; fi
grep -q 'Restore failed (48): pg_restore needs a role' "$fixture/log"
grep -q '(phase=grants reason=missing-role)' "$fixture/log"
pending=("$archives"/unverified-*.age)
[[ -s "${pending[0]}" ]]
cmp "$fixture/original" "$archives"/tireshop-*.age
if offline=yes broken=restore run_backup retry; then exit 1; fi
if offline=yes broken=unexpected run_backup retry; then exit 1; fi
if offline=yes broken=table run_backup retry; then exit 1; fi
grep -Fq 'table=catalog.products SQLSTATE=42P07 source=heap.c:1194' "$fixture/log"
offline=yes run_backup verify
if grep -q synthetic "$fixture/log" "$fixture/original" "${pending[0]}"; then exit 1; fi
offline=yes run_backup retry
[[ ! -e "${pending[0]}" && -s "${pending[0]/unverified-/tireshop-}" ]]
if offline=yes run_backup retry; then exit 1; fi
echo 'PASS: restore failure is redacted, encrypted snapshot can be retried offline'
echo 'PASS: offline verification and preservation of previous backups on failure'

# No Terraform provider, local state or cloud access in this host simulation.
terraform_bin="$MISE_DATA_DIR/installs/terraform/$(mise config get --file mise.toml tools.terraform)"
mkdir -p "$terraform_bin"
cat > "$terraform_bin/terraform" <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
root=${1#-chdir=}
[[ "$root" != "$PWD"* && -s "$root/.terraform.lock.hcl" ]]
[[ "$TF_WORKSPACE" == default && -z "${TF_CLI_ARGS_apply:-}" ]]
grep -q 'prefix = "tireshop/backup"' "$root/main.tf"
shift
case "$*" in
  'init -input=false -lockfile=readonly -backend-config=bucket=tireshop-migrator-123') touch "$root/initialized" ;;
  'apply -lock-timeout=60s -var=stage='*)
    [[ -f "$root/initialized" && -s "$root/job.tf" ]]
    stage=${3#-var=stage=}
    case "$stage" in
      trial)
        grep -q 'recipient = "age1' "$root/job.auto.tfvars"
        grep -q 'password = "2"' "$root/job.auto.tfvars"
        grep -q 'ca = "1"' "$root/job.auto.tfvars"
        if grep -q 'AGE-SECRET' "$root/job.auto.tfvars"; then exit 1; fi ;;
      schedule|pause)
        [[ "$*" != *@* && "$TF_VAR_backup_alert_email" == ${expected_email:-backup+test@example.invalid} ]]
        if [[ -f "$root/job.auto.tfvars.json" ]]; then
          grep -q 'tested-image' "$root/job.auto.tfvars.json"
        else
          [[ "$stage" == pause && -s "$root/job.auto.tfvars" ]]
        fi
        if grep -q '@example.invalid' "$root"/*.auto.tfvars*; then exit 1; fi
        printf '%s' "$TF_VAR_backup_alert_email" > channel ;;
      *) [[ ! -v TF_VAR_backup_alert_email ]] ;;
    esac
    echo "$stage" > applied ;;
  'state list')
    echo google_storage_bucket.archives
    echo google_secret_manager_secret.password
    if [[ $(cat applied) != prepare ]]; then echo 'google_artifact_registry_repository.backup[0]'; fi ;;
  'output -raw stage') cat applied ;;
  'output -raw backup_alert_email') cat channel ;;
  'output -json job') echo '{"image":"tested-image"}' ;;
  *) exit 1 ;;
esac
SCRIPT
chmod 700 "$terraform_bin/terraform"
prepare() { bash deploy/backup/production.sh prepare >>"$fixture/log" 2>&1; }
for state in '999 True enforced True' '123 False enforced True' '123 True inherited True' '123 True enforced False'; do
  if metadata="$state" prepare; then exit 1; fi
  [[ ! -e applied ]]
done
TF_CLI_ARGS_apply=-auto-approve prepare || { tail -8 "$fixture/log"; exit 1; }
[[ -f applied ]]
echo 'PASS: owner-only preparation checks the backend and keeps interactive approval'

mkdir build
printf synthetic-build > build/backup-linux-amd64.tar.gz
hash=$(sha256sum build/backup-linux-amd64.tar.gz)
owner() { bash deploy/backup/production.sh "$@" >>"$fixture/log" 2>&1; }
if owner trial "$(printf '%064d' 0)" || secret_state=DISABLED owner trial "${hash%% *}"; then exit 1; fi
[[ ! -e built && ! -e executed ]]
if broken=restore owner trial "${hash%% *}"; then exit 1; fi
[[ -f built && -f executed && $(cat applied) == trial ]]
if owner schedule <<< 'backup+test@example.invalid'; then exit 1; fi
[[ ! -e channel ]]
owner run
grep -q 'PASS: GCS restore tireshop-backup-new42' "$fixture/log"
if owner schedule <<< '' || owner schedule <<< 'bad address' || owner schedule <<< 'a@example.invalid,b@example.invalid'; then exit 1; fi
[[ $(cat applied) == trial && ! -e channel ]]
owner schedule <<< 'backup+test@example.invalid'
[[ $(cat applied) == schedule && $(cat channel) == backup+test@example.invalid ]]
if owner trial "${hash%% *}"; then exit 1; fi
owner pause </dev/null
[[ $(cat applied) == pause ]]
owner trial "${hash%% *}" </dev/null
owner schedule </dev/null
expected_email=other@example.invalid owner schedule --change-email <<< 'other@example.invalid'
[[ $(cat channel) == other@example.invalid ]]
if grep -q '@example.invalid' "$fixture/log"; then exit 1; fi
echo 'PASS: backup-only email, hidden input, pause, upgrade, resume and address change'
owner verify tireshop-backup-new42
if owner verify '../invalid'; then exit 1; fi
echo 'PASS: precise GCS download, failed restore blocks scheduling, verified run enables schedule and pause'
