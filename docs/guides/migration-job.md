# Миграции в Cloud Run Jobs

Job хранит шаблон запуска контейнера. Каждый запуск создаёт отдельное
исполнение (Execution). У нас в нём одна задача (Task) с одним контейнером,
1 vCPU, 512 MiB, лимитом пять минут и без автоматических повторов.
Контейнер завершается с кодом 0 после проверки всех трёх версий. HTTP-сервер
и публичный маршрут для него не нужны.

## 1. Попробовать локально

Проверьте ветку и путь в терминале dev container.

```bash
git branch --show-current
git worktree list
```

В каждой рабочей копии свой `mise.toml`. Если в `/workspace` открыта
другая ветка, а `feat/gitops-readiness` уже занята в `/workspace/.tmp/gitops`,
перейдите в эту папку. Повторно переключать ветку не нужно.

```bash
cd /workspace/.tmp/gitops
```

Можно остаться в исходной папке и указать путь для одной команды
через `mise -C /workspace/.tmp/gitops run test:migrator`.
После слияния используйте любую копию с задачей `test:migrator`.
Далее команды приведены для корня выбранной рабочей копии.

```bash
mise run test:migrator
mise run gitops:test
mise run infra:check
mise run migrator:prepare
```

Первый тест создаёт одноразовую БД на postgres:5432. Найдите в выводе
Pending, затем два успешных прохода и номера версий для catalog, requests
и exchange. В конце ожидаются отказы при старой цели и попытке занять
уже занятую блокировку. Итоговый код выхода 0 означает успех. БД и роли
удаляются. Второй тест имитирует ответы Google API, третий проверяет
планы без облачных ключей.

Последняя команда собирает архив `build/migrator-linux-amd64.tar.gz`.
Внутри Dockerfile, скрипты, целевые версии, SQL и Goose для linux/amd64.
Это входные файлы для Docker. На ARM64 задача получает бинарник для целевой
архитектуры по URL из mise.lock, сверяет SHA-256 и кладёт его в архив.
В dev container для локальных тестов остаётся нативный Goose.
Архив доступен на хосте в той же рабочей копии. Для вложенного worktree
это `.tmp/gitops/build/migrator-linux-amd64.tar.gz` от корня проекта на хосте.

[Скрипт Aiven](../../scripts/aiven-migrate.sh) предназначен только для
доверенной среды владельца и Job. В dev container его не запускайте.
Команда без аргументов показывает status. Команды `status` и `version`
по умолчанию обходят все схемы, для одной можно добавить её имя.
Команда `up-to` берёт все три цели из [production.json](../../deploy/environments/production.json).
Для ручного восстановления совместимого набора допустимы три числа
в порядке catalog, requests, exchange. Два числа отклоняются. Down отсутствует.

## 2. Собрать образ для первой Job

Для учебного запуска достаточно Docker с поддержкой linux/amd64, gcloud,
доступа к тестовому проекту и архива из шага 1. Сборку и публикацию
выполняет владелец на доверенном хосте. Не передавайте Docker socket,
учётные данные Google или пароль Aiven в контейнер агента.

### Проверить Buildx на хосте

Для `COPY --chmod` нужен BuildKit. Проверьте плагин командой
`docker buildx version`. Если она выводит версию, переходите к проверке
сборщика. В Docker Desktop плагин входит в поставку.

На macOS с Lighter команда `docker context ls` показывает, с каким
Docker Engine работает клиент. Сам плагин запускается на Mac. Если Docker
не знает команду `buildx`, установите [Buildx через Homebrew](https://formulae.brew.sh/formula/docker-buildx).
Если клиент всё ещё не видит плагин, создайте ссылку в
[каталоге плагинов Docker CLI](https://github.com/docker/buildx#manual-download).

```bash
brew install docker-buildx
if ! docker buildx version >/dev/null 2>&1; then
  plugins="${DOCKER_CONFIG:-$HOME/.docker}/cli-plugins"
  mkdir -p "$plugins"
  ln -s "$(brew --prefix docker-buildx)/bin/docker-buildx" "$plugins/docker-buildx"
fi
docker buildx version
```

Если ссылка уже существует, проверьте её через `ls -l "$plugins/docker-buildx"`
перед заменой. Переключать контекст и перезапускать Lighter для установки
плагина не требуется.

Проверьте активный сборщик и запустите команду в базовом образе мигратора.

```bash
docker buildx inspect --bootstrap
docker run --rm --platform linux/amd64 debian:bookworm-slim dpkg --print-architecture
```

Если у `lighter` статус `running`, а контейнер вывел `amd64`, переходите
к сборке, даже если в Platforms указана только `linux/arm64`.
BuildKit [определяет платформы отдельным тестом](https://github.com/moby/buildkit/blob/v0.23.2/util/archutil/check_unix.go).
Выполнение команд внутри сборки проверит шаг `RUN` в Dockerfile.
Ошибка доступа к `/var/run/docker.sock` у неактивного `default`
в `docker buildx ls` не мешает работе выбранного `lighter`.

При ошибке запуска amd64 в Lighter проверьте Rosetta через `lighter doctor`.
[Запуск x86-64 в Lighter](https://github.com/fieldwork-ai/lighter/blob/v0.13.11/docs/x86-64.md).

### Собрать и проверить мигратор

Откройте Bash командой `bash` в корне основной рабочей копии **на хосте**.
Для обычной копии после слияния используйте `build/migrator-linux-amd64.tar.gz`.

```bash
set -euo pipefail
archive=.tmp/gitops/build/migrator-linux-amd64.tar.gz
bundle=$(tar -xOzf "$archive" ./bundle)
[[ "$bundle" =~ ^[0-9a-f]{64}$ ]]
docker buildx build --load --pull --platform linux/amd64 -t "migrator:$bundle" \
  -f deploy/migrator/Dockerfile - < "$archive"
platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "migrator:$bundle")
echo "Image platform: $platform"
[[ "$platform" == linux/amd64 ]]
docker run --rm --platform linux/amd64 --network none --entrypoint /bin/bash "migrator:$bundle" -ec '
  bash .github/scripts/release-policy.sh
  psql --version
  for schema in catalog requests exchange; do
    goose -env none -dir "migrations/$schema" validate
  done'
```

Флаг `--load` загружает результат в локальное хранилище
образов для следующего `docker run`. [Справка Buildx](https://docs.docker.com/reference/cli/docker/buildx/build/).

Здесь `-` передаёт Docker [архив через стандартный ввод](https://docs.docker.com/build/building/context/).
Путь после `-f` относится к файлу внутри архива. Команда `docker run` запускает
проверки без сети. На ARM для неё нужна эмуляция amd64 в Docker или хост
с amd64. Запуск обычного entrypoint без секретов завершится ошибкой.

### Быстрый запуск в Cloud Run

Для готового образа шаги 3 и 4 можно заменить одной командой. В терминале
Mac из корня основной копии для вложенного worktree выполните

```bash
bash .tmp/gitops/deploy/migrator/demo.sh
```

Из корня самой ветки используйте `bash deploy/migrator/demo.sh`.
Если Google Cloud CLI отсутствует, на Mac установите его через
`brew install --cask gcloud-cli` и войдите через `gcloud auth login`.
Нужен тестовый проект с биллингом и правами на включение API, создание
репозитория, публикацию образа, создание и использование сервисного
аккаунта, создание и запуск Job.

[Скрипт](../../deploy/migrator/demo.sh) проверит образ локально без сети,
покажет активную учётную запись и запросит ID тестового проекта. После
ввода ID он включит API, настроит помощник авторизации Docker для
`europe-west4-docker.pkg.dev` и опубликует образ. В регионе `europe-west4`
он использует отдельный репозиторий, сервисный аккаунт и Job с именем
`migration-demo`. Скрипт не выдаёт роли и не подключает секреты. Облачные
операции и хранение образа могут стоить денег.

Откройте ссылку из терминала и вкладку Logs у исполнения. Ожидаются
`PASS: catalog SQL`, `PASS: requests SQL` и `PASS: exchange SQL`.
Job сверяет хеш из архива с файлом в образе и проверяет файлы через Goose.
SQL в БД не выполняется. Скрипт дождётся завершения Job.

При сбое до создания Job повторите команду. Существующую Job скрипт
не меняет. Для повтора проверьте её команду в консоли и нажмите Execute.
После практики удалите учебную Job, её сервисный аккаунт и учебный
репозиторий с образом, если они больше не нужны.

## 3. Загрузить образ в Artifact Registry

Проверьте активную учётную запись. Выберите проект с подключённым
биллингом. Учебную Job удобнее создать в отдельном проекте.
Выполняйте следующие шаги в той же Bash-сессии. Вводите свой ID проекта.

```bash
gcloud auth list --filter=status:ACTIVE
read -rp 'Google Cloud project ID: ' project
region=europe-west4
repo="$region-docker.pkg.dev/${project:?}/migrations/migrator"
```

При первом подключении включите API и создайте приватный Docker-репозиторий.
Если ресурсы уже подготовлены, пропустите соответствующие команды.

```bash
gcloud services enable run.googleapis.com artifactregistry.googleapis.com iam.googleapis.com --project="$project"
gcloud artifacts repositories create migrations --repository-format=docker \
  --location="$region" --project="$project"
```

После локальной проверки загрузите образ и получите его адрес по digest.
Команда `configure-docker` добавляет помощник авторизации в настройки Docker.

```bash
gcloud auth configure-docker "$region-docker.pkg.dev"
docker tag "migrator:$bundle" "$repo:$bundle"
docker push "$repo:$bundle"
digest=$(gcloud artifacts docker images describe "$repo:$bundle" \
  --project="$project" --format='value(image_summary.digest)')
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
image="$repo@$digest"
printf 'image = "%s"\nbundle = "%s"\n' "$image" "$bundle"
```

Хеш bundle описывает входы мигратора. Digest образа учитывает также ОС
и пакеты. Сверьте его с выводом docker push.

## 4. Первая учебная Job без базы

Создайте отдельный сервисный аккаунт без ролей и секретов. Учебная Job
переопределяет команду контейнера и только проверяет структуру миграций.
Эти команды создают ресурсы GCP и расходуют квоту.

```bash
gcloud iam service-accounts create migration-demo --project="$project"
gcloud run jobs create migration-demo --project="$project" --region="$region" \
  --service-account="migration-demo@$project.iam.gserviceaccount.com" \
  --image="$image" --command=/bin/bash --args=.github/scripts/release-policy.sh \
  --tasks=1 --max-retries=0 --task-timeout=60s
gcloud run jobs execute migration-demo --project="$project" --region="$region" --wait
```

В Cloud Run → Jobs → migration-demo откройте Executions и проверьте
одну успешную задачу. Повторите только последнюю команду. Появится
второе исполнение с собственным именем. После практики удалите учебную
Job и её учётную запись через консоль. Проверьте, нужен ли ещё учебный
образ в Artifact Registry. На этом учебный запуск завершён.

## 5. Отдельно подключить production

Для production владелец проверяет коммит, SQL, Dockerfile, скрипты и
mise.lock и заново выполняет подготовку и сборку из доверенной чистой
копии. Используйте шаги 1–3 с проектом `tireshop-513806`. Перед выдачей прав
Job сверьте digest одобренной сборки. Для Terraform нужны mise и ADC.
Для ручной команды Aiven нужны psql 15+ и Goose из mise.

- Создайте отдельный приватный версионируемый бакет для state и секрет
  `tireshop-migration-password`. В консоли Secret Manager добавьте пароль
  отдельного LOGIN `defaultdb_migration_login`. Сохраните номер версии.
  Для CA используйте существующий `tireshop-ca`.
- Подготовьте [роли и схемы](gcp.md), включая [exchange](deployment.md).
  Проверьте восстановление и правила доступа Aiven. Используйте прямое
  TLS-подключение с verify-full. Для блокировки нужна постоянная сессия
  PostgreSQL. Учтите соединение psql сверх соединений Goose.
- Уберите старые AIVEN_MIGRATION_PASSWORD и AIVEN_CA из GitHub, включая
  repository и environment secrets. Если пароль там хранился, смените его.
  Проверка owner в [руководстве GitOps](gitops.md) ищет эти имена в production.
  Проверьте также унаследованные права на уровне проекта и организации.

[Отдельный проект Terraform](../../deploy/migrator/main.tf) применяет владелец.
Укажите имя нового бакета в MIGRATOR_STATE_BUCKET. В локальный файл
`deploy/migrator/production.tfvars` внесите две строки image и bundle
из шага 3 и номера версий, например `versions = { password = "2", ca = "1" }`.
Сами значения секретов не вводите. Проверьте план перед подтверждением.

```bash
umask 077
work=$(mktemp -d)
mise install --locked terraform
mise exec -- terraform -chdir=deploy/migrator init -lockfile=readonly \
  -backend-config="bucket=${MIGRATOR_STATE_BUCKET:?}"
mise exec -- terraform -chdir=deploy/migrator plan -var-file=production.tfvars -out="$work/job.tfplan"
```

Проверьте точный digest, версии, отсутствие лишних прав и удалений.
Когда миграции готовы к применению, выполните отдельной командой

```bash
mise exec -- terraform -chdir=deploy/migrator apply "$work/job.tfplan"
```

Проверьте эффективные права `tireshop-deploy`. На этой Job нужны только
Viewer и Invoker. Исключите изменение Job, запуск с overrides, actAs
для мигратора, чтение его пароля и запись в отдельный бакет или репозиторий.
Секреты монтируются файлами при запуске от имени `tireshop-migrator`.
[Границы доверия](../decisions/0024-migration-job.md).

**С этого момента вызов Job может изменить production.** Учебная проверка
не проверяет доступ к Aiven. До включения [автовыпуска](gitops.md) проведите
репетицию в изолированном окружении с отдельными реквизитами и адресом.
Текущий адрес в скрипте жёстко задан для production. Переменные PGHOST
и PGDATABASE его не переопределяют.

## 6. Проверить выпуск и повтор

После успешного CI на main событие workflow_run запускает
[Deploy Cloud Run](../../.github/workflows/deploy-cloud-run.yml). При
включённом GITOPS_ENABLED после проверок, фиксации тега и плана Terraform
[скрипт запуска](../../.github/scripts/run-migrator.sh) вызывает Cloud Run API
через curl с временным токеном Google из WIF. Он сравнивает bundle с Job, передаёт etag без overrides
и ждёт завершения именно полученной операции до семи минут. В Summary
должны появиться имя исполнения и хеш. В Cloud Run проверьте три строки
PASS с версиями. Только после успеха разрешены API и публикация витрины.
При изменении входных файлов повторите подготовку, сборку, публикацию и обновление Job.

При ошибке соединения, таймауте или несовпадении версии сначала проверьте
Execution и историю Goose. Отмена Actions не отменяет запущенную Job.
Возможен частичный успех по схемам. Устраните причину и повторите CI
для текущего main после завершения предыдущего исполнения. Уже применённые
миграции Goose пропустит. Сверка по расписанию SQL не запускает.

[Запуск Jobs](https://docs.cloud.google.com/run/docs/execute/jobs) ·
[API запуска](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/run) ·
[Секреты Job](https://docs.cloud.google.com/run/docs/configuring/jobs/secrets)
