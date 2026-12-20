# Миграции в Cloud Run Jobs

Job хранит шаблон запуска контейнера. Каждый запуск создаёт отдельное
исполнение (Execution). У нас в нём одна задача (Task) с одним контейнером,
1 vCPU, 512 MiB, лимитом пять минут и без автоматических повторов.
Контейнер завершается с кодом 0 после проверки всех трёх версий. HTTP-сервер
и публичный маршрут для него не нужны.

## 1. Попробовать локально

В Linux dev container выполните из корня репозитория следующие команды.

```bash
mise run test:migrator
mise run gitops:test
mise run infra:check
bash deploy/migrator/bundle.sh
```

Первый тест создаёт одноразовую БД на postgres:5432. Найдите в выводе
Pending, затем два успешных прохода и номера версий для catalog, requests
и exchange. В конце ожидаются отказы при старой цели и попытке занять
уже занятую блокировку. БД и роли удаляются. Второй тест имитирует
ответы Google API, третий проверяет планы без облачных ключей.
Последняя команда печатает SHA-256 входов мигратора.

[Скрипт Aiven](../../scripts/aiven-migrate.sh) предназначен только для
доверенной среды владельца и Job. В dev container его не запускайте.
Команда без аргументов показывает status. Команды `status` и `version`
по умолчанию обходят все схемы, для одной можно добавить её имя.
Команда `up-to` берёт все три цели из [production.json](../../deploy/environments/production.json).
Для ручного восстановления совместимого набора допустимы три числа
в порядке catalog, requests, exchange. Два числа отклоняются. Down отсутствует.

## 2. Подготовить ресурсы владельца

Далее работает владелец вне среды агента. Для ручной команды нужны psql 15+ и Goose из mise. Нужны проверенный коммит релиза,
доверенный Linux amd64, Docker с BuildKit, gcloud, mise, jq и доступ Terraform
через ADC. Проверьте проект и учётную запись. Не копируйте ключи в checkout.

- В проекте tireshop-513806 создайте приватный Docker-репозиторий
  `migrations` в europe-west4, отдельный приватный версионируемый бакет
  для state и секрет `tireshop-migration-password`. В консоли Secret Manager
  добавьте пароль отдельного LOGIN `defaultdb_migration_login`. Сохраните
  номер версии. Для CA используйте существующий `tireshop-ca`.
- Подготовьте [роли и схемы](gcp.md), включая [exchange](deployment.md).
  Проверьте восстановление и правила доступа Aiven. Используйте прямое
  TLS-подключение с verify-full. Для блокировки нужна постоянная сессия
  PostgreSQL. Учтите соединение psql сверх соединений Goose.
- Уберите старые AIVEN_MIGRATION_PASSWORD и AIVEN_CA из GitHub, включая
  repository и environment secrets. Если пароль там хранился, смените его.
  Проверка owner в [руководстве GitOps](gitops.md) ищет эти имена в production.
  Проверьте также унаследованные права на уровне проекта и организации.

## 3. Собрать и проверить образ

Перед сборкой просмотрите SQL, Dockerfile, скрипты и mise.lock в чистой
копии одобренного коммита. Запускайте команды из корня в одной оболочке.

```bash
set -euo pipefail
umask 077
mise install --locked aqua:pressly/goose terraform
work=$(mktemp -d)
bundle=$(bash deploy/migrator/bundle.sh "$work/context")
repo=europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator
tag="$repo:$bundle"
docker build --pull --platform linux/amd64 -t "$tag" \
  -f "$work/context/deploy/migrator/Dockerfile" "$work/context"
docker run --rm --network none --entrypoint /bin/bash "$tag" -ec '
  bash .github/scripts/release-policy.sh
  psql --version
  for schema in catalog requests exchange; do
    goose -env none -dir "migrations/$schema" validate
  done'
gcloud auth configure-docker europe-west4-docker.pkg.dev
docker push "$tag"
image=$(docker image inspect --format '{{json .RepoDigests}}' "$tag" |
  jq -er --arg repo "$repo" 'map(select(startswith($repo+"@sha256:"))) | unique | select(length==1) | .[0]')
printf 'image = "%s"\nbundle = "%s"\n' "$image" "$bundle"
```

Сборка копирует только нужные файлы и сверяет бинарник Goose с linux-x64
из mise.lock. Хеш входов позволяет повторно использовать Job при изменении
только API. Digest опубликованного образа закрепляет также ОС и пакеты.
При обновлении базового образа проверьте новый digest даже с прежним bundle.

## 4. Первая учебная Job без базы

Для пробы создайте отдельный сервисный аккаунт `migration-demo` без ролей
и секретов. Команда ниже только проверяет структуру файлов в образе.
Она создаёт ресурсы GCP и расходует квоту.

```bash
gcloud run jobs create migration-demo --project=tireshop-513806 --region=europe-west4 \
  --service-account=migration-demo@tireshop-513806.iam.gserviceaccount.com \
  --image="$image" --command=/bin/bash --args=.github/scripts/release-policy.sh \
  --tasks=1 --max-retries=0 --task-timeout=60s
gcloud run jobs execute migration-demo --project=tireshop-513806 --region=europe-west4 --wait
```

В Cloud Run → Jobs → migration-demo откройте Executions и проверьте
одну успешную задачу. Повтор создаёт новое исполнение той же Job.
После практики удалите учебную Job и её учётную запись через консоль.

## 5. Подключить мигратор

[Отдельный проект Terraform](../../deploy/migrator/main.tf) применяет владелец.
Укажите имя нового бакета в MIGRATOR_STATE_BUCKET. В локальный файл
`deploy/migrator/production.tfvars` внесите две строки image и bundle
из шага 3 и номера версий, например `versions = { password = "2", ca = "1" }`.
Сами значения секретов не вводите. Проверьте план перед подтверждением.

```bash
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

После CI на main Actions сравнивает bundle с Job, передаёт etag без overrides
и ждёт завершения именно полученной операции до семи минут. В Summary
должны появиться имя исполнения и хеш. В Cloud Run проверьте три строки
PASS с версиями. Только после успеха разрешены API и публикация витрины.
При изменении входных файлов заново выполните шаги 3 и 5.

При ошибке соединения, таймауте или несовпадении версии сначала проверьте
Execution и историю Goose. Отмена Actions не отменяет запущенную Job.
Возможен частичный успех по схемам. Устраните причину и повторите CI
для текущего main после завершения предыдущего исполнения. Уже применённые
миграции Goose пропустит. Сверка по расписанию SQL не запускает.

[Запуск Jobs](https://docs.cloud.google.com/run/docs/execute/jobs) ·
[API запуска](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/run) ·
[Секреты Job](https://docs.cloud.google.com/run/docs/configuring/jobs/secrets)
