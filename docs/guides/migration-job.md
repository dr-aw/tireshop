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
другая ветка, а `feat/terraform-migrator` уже занята в `/workspace/.tmp/gitops`,
перейдите в эту папку. Повторно переключать ветку не нужно.

```bash
cd /workspace/.tmp/gitops
```

Можно остаться в исходной папке и указать путь для одной команды
через `mise -C /workspace/.tmp/gitops run test:migrator`.
Для production нужна копия с `deploy/migrator/production.sh`.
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
Команда `check` проверяет три схемы только для чтения. Без аргументов
скрипт показывает status. Команды `status` и `version`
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

## 5. Production через Terraform

Команды выполняет владелец на Mac. [Скрипт](../../deploy/migrator/production.sh)
использует [отдельный корень Terraform](../../deploy/migrator/main.tf) для
`tireshop-513806` в `europe-west4`. Учебная `migration-demo`, аккаунты
API и их state остаются на месте. Уже используемые API Google Cloud
(Run, IAM, Storage, Artifact Registry и Secret Manager) должны быть включены.
Если одноимённые production-ресурсы уже существуют вне этого state,
сначала проверьте их владельца и подготовьте импорт. Не удаляйте их.

В dev container проверьте исходники и выполните `mise run migrator:prepare`
в чистой копии с режимом `check`. Сохраните вторую контрольную сумму из
вывода, SHA-256 файла архива. Первая строка содержит хеш входов (bundle),
который сверяет GitHub. Учебный образ из прошлой версии для проверки
подключения не подходит.

### Подготовить ресурсы

На Mac нужны gcloud, Docker с Buildx и mise. Установите отсутствующий
mise командой `brew install mise`. Проверьте код и конфигурацию mise до
подтверждения доверия. Из корня основной копии перейдите в каталог с
мигратором. Если уже открыли его как корень проекта, пропустите `cd`.

```bash
cd .tmp/gitops
mise trust ./mise.toml
gcloud auth list --filter=status:ACTIVE
gcloud auth application-default login
bash deploy/migrator/production.sh prepare
```

Для Terraform при входе через ADC выберите того же владельца, что и в
gcloud. Учётные данные остаются на Mac. Скрипт установит Terraform из
mise.lock. Перед первым планом gcloud создаст бакет
`tireshop-migrator-<номер проекта>` с версиями, единым контролем доступа и
запретом публичного доступа. Он нужен для инициализации backend. Проверьте
права на бакет с учётом наследования от проекта. Не давайте доступ
`tireshop-deploy`. При сбое включения версий проверьте настройки бакета
до повтора. Terraform использует префикс `tireshop/migrator`.

Проверьте план до ввода `yes`. Для первого запуска ожидаются три создания
и ноль удалений. Terraform подготовит Docker-репозиторий `migrations`,
аккаунт `tireshop-migrator` и пустой секрет `tireshop-migration-password`.
Job и выдача прав появятся позже. Остановка на подтверждении Terraform
оставляет уже созданный бакет. При повторном использовании состояние
ресурсов всегда сверяйте с планом.

### Указать версии и проверить подключение

1. В [Secret Manager](https://console.cloud.google.com/security/secret-manager?project=tireshop-513806)
   добавьте версию секрета `tireshop-migration-password` с действующим
   паролем LOGIN `defaultdb_migration_login` без перевода строки. Для
   существующего `tireshop-ca` используйте версию CA действующих API.
   Запишите только номера активных версий. Скрипт читает метаданные версий.
2. Сверьте [права и схемы Aiven](gcp.md), включая [exchange](deployment.md),
   прямое подключение с verify-full и разрешённые адреса Cloud Run.
   На существующей БД не повторяйте начальный bootstrap. Для блокировки
   нужен отдельный сеанс PostgreSQL сверх соединения рабочего процесса.
3. В следующей команде замените два числа на версии пароля и CA, затем
   укажите проверенный SHA-256 архива из dev container.

```bash
bash deploy/migrator/production.sh check 2 1 ARCHIVE_SHA256
```

Скрипт настроит авторизацию Docker, соберёт образ linux/amd64 и загрузит
его в Artifact Registry **до подтверждения плана**. Сверьте digest из
docker push с планом. При первом запуске ожидаются Job и две привязки
secretAccessor для неё. Убедитесь, что в аргументах контейнера стоит
`aiven-migrate.sh check`, проверьте обе версии секретов и отсутствие
удалений. Значения секретов в Terraform не передаются. После `yes`
сверьте команду в [Cloud Run](https://console.cloud.google.com/run/jobs/details/europe-west4/tireshop-migrator/executions?project=tireshop-513806)
и выполните Job отдельно.

```bash
gcloud run jobs execute tireshop-migrator --project=tireshop-513806 --region=europe-west4 --wait
```

В Logs ожидаются три строки `current=… target=…` и
`PASS: read-only migration check`. Проверка под ролью мигратора читает
историю в транзакциях READ ONLY. Отсутствующая таблица версий означает
версию 0. На рабочей схеме неожиданная версия 0 требует расследования.
Если нет доступа к схеме или БД опережает образ, выполнение останавливается.
Проверка не доказывает, что все изменения DDL удастся применить.

### Разрешить миграции и отдельно подключить GitHub

До перехода к записи проверьте [копию и восстановление Aiven](backups.md) в
изолированной среде, совместимость текущих API и ожидаемые изменения SQL.
Адрес Aiven в скрипте фиксирован. Для репетиции используйте локальную
тестовую БД и отдельно подготовленное окружение восстановления.

```bash
bash deploy/migrator/production.sh migrate
```

План должен убрать переопределение команды и аргументов Job, сохранив
проверенные digest, bundle и версии секретов из state. **После подтверждения
каждый запуск Job может менять production.** Terraform сам Job не запускает.
В согласованное окно выполните команду `gcloud run jobs execute` из
предыдущего раздела. Сверьте все три строки PASS с целями из
[production.json](../../deploy/environments/production.json) и повторите запуск.

Только после успешного повтора и сверки IAM выдайте доступ для CD.

```bash
bash deploy/migrator/production.sh release
```

Ожидаются две привязки на Job для `tireshop-deploy` (Viewer и Invoker).
После `release` выполните [проверку IAM](#проверить-права-мигратора).
Удалите старые AIVEN_MIGRATION_PASSWORD и AIVEN_CA из GitHub и смените пароль,
если он туда попадал. [Границы доверия](../decisions/0024-migration-job.md).

Скрипт проверяет предыдущий режим по state. Успех конкретного исполнения
проверяет владелец в Cloud Run. Теперь можно [подключить Cloud Build](migrator-cloud-build.md)
для сборки и одобрения новых образов. При ручной смене образа или версии секрета пройдите
этапы с `check` заново. Если CD уже подключён, сначала приостановите
автовыпуск. Возврат в `check` снимает обе привязки CD и приостанавливает
подключённые триггеры. После `release` включите их снова командой `cloud-build`.
[Включение GitOps](gitops.md) выполняется отдельно.

### Проверить права мигратора

На доверенном Mac из корня проекта под учётной записью владельца запустите
[проверку](../../deploy/migrator/audit-iam.sh). Для уже подключённой Job
повторять `production.sh release` не требуется.

```bash
bash deploy/migrator/audit-iam.sh
```

Скрипт сверяет сервисный аккаунт Job и прямые привязки Viewer и Invoker.
Затем [Policy Troubleshooter](https://docs.cloud.google.com/sdk/gcloud/reference/policy-intelligence/troubleshoot-policy/iam)
оценивает разрешения с учётом унаследованных политик. Скрипт не меняет IAM,
не запускает Job и не получает значения секретов.

- `tireshop-migrator` должен читать пароль мигратора и CA.
- `tireshop-deploy` должен видеть и запускать Job. Проверяем запрет на
  изменение Job и её IAM, запуск с overrides, использование учётной записи
  мигратора, чтение и добавление версий пароля, загрузку образа в
  `migrations` и запись в отдельный бакет состояния мигратора.
- У трёх API не должно быть доступа к паролю мигратора.

`PASS` подтверждает перечисленные проверки. `FAIL` указывает на расхождение.
При `UNKNOWN` проверка не завершена. Если API выключен, владелец может
включить [Policy Troubleshooter API](https://console.cloud.google.com/apis/library/policytroubleshooter.googleapis.com?project=tireshop-513806)
и повторить команду. Для `UNKNOWN_INFO` скрипт отдельно показывает оценки
`allow` и `deny`. Например, `allow=GRANTED deny=UNKNOWN_INFO` означает, что
разрешение найдено, но проверяющему недоступна полная оценка запретов.
Проверьте [доступ проверяющего к политикам](https://docs.cloud.google.com/policy-intelligence/docs/troubleshoot-access#required-permissions)
на проекте и его родительских ресурсах. Выдавать дополнительные права
сервисным аккаунтам по такому результату не нужно. Для `UNKNOWN_CONDITIONAL`
изучите условия привязки. `UNAVAILABLE` означает, что ответ не содержит
распознанной оценки. Только итоговый статус определяет результат проверки.
Для разбора передавайте только строки статуса.

Проверка не подтверждает вход GitHub через WIF, ожидание операции Cloud Run
или применение SQL. Сверьте [следующие шаги GitOps](gitops.md#3-подготовить-первый-выпуск)
и историю исполнений отдельно.

## 6. Проверить выпуск и повтор

После успешного CI на main событие workflow_run запускает
[Deploy Cloud Run](../../.github/workflows/deploy-cloud-run.yml). При
включённом GITOPS_ENABLED после проверок, фиксации тега и плана Terraform
[скрипт запуска](../../.github/scripts/run-migrator.sh) вызывает Cloud Run API
через curl с временным токеном Google из WIF. Он сравнивает bundle с Job, передаёт etag без overrides
и ждёт завершения именно полученной операции до семи минут. В Summary
должны появиться имя исполнения и хеш. В Cloud Run проверьте три строки
PASS с версиями. Только после успеха разрешены API и публикация витрины.
При изменении входных файлов [одобрите сборку в GCP](migrator-cloud-build.md)
или повторите ручную подготовку, сборку, публикацию и обновление Job.
CD ждёт совпадения хеша до десяти минут и повторно проверяет main.

При ошибке соединения, таймауте или несовпадении версии сначала проверьте
Execution и историю Goose. Отмена Actions не отменяет запущенную Job.
Возможен частичный успех по схемам. Устраните причину и повторите CI
для текущего main после завершения предыдущего исполнения. Уже применённые
миграции Goose пропустит. Сверка по расписанию SQL не запускает.

[Запуск Jobs](https://docs.cloud.google.com/run/docs/execute/jobs) ·
[API запуска](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/run) ·
[Секреты Job](https://docs.cloud.google.com/run/docs/configuring/jobs/secrets)
