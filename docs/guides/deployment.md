# CI и выпуск магазина

## Выпуск управления сеансами

Примените миграцию requests 00008 по [руководству Aiven](gcp.md), затем
обновите requests и статику. Прежние сеансы старше четырёх часов истекут
при миграции. У старых клиентов нет отметок действий, поэтому им нужно
обновить страницу. Перед выпуском проверьте, что шлюз передаёт обе строки
`Set-Cookie` при входе отдельно и не кеширует ответы `/api/admin/*`.
В двух профилях браузера проверьте уведомление и отзыв одного из сеансов.
Проверьте [события входа и план оповещений](../../OWASP.md).

## Выпуск ролей сотрудников

В доверенной среде проверьте версии по [руководству Aiven](gcp.md).
Если catalog уже на 00013, а requests на 00003, выполните
`bash scripts/aiven-migrate.sh up-to 13 4`. Миграция requests 00004 сохраняет
существующих администраторов. Схемы каталога и обмена для ролей не меняются.

Затем обновите requests, catalog и exchange, после них опубликуйте frontend.
До обновления requests новые catalog и exchange отклонят сессию без роли.
Старые сервисы не получат подтверждения сессии оператора или наблюдателя.
Перед выдачей логинов проверьте все три сервиса и вход администратора.
При откате сохраните миграцию. Старая версия requests допускает только admin.
Маршрут `/api/admin/{rest+}` должен передавать заголовки и тело в requests.

## Проверки GitHub Actions

Пока GitHub App не подключена, оставьте `AGENT_DELIVERY_ENABLED` и
`GITOPS_ENABLED` выключенными или незаданными. Вручную откройте PR из
ветки задачи в `dev`, проверьте diff и **CI result**, выберите **Create a merge commit**.
Дождитесь успеха всего CI на `dev`, включая **images**. Так же проведите
PR `dev → main`. Для ручного выпуска берите ID успешного CI из `main`.
У публикации витрины свой флаг `YANDEX_STATIC_DEPLOY_ENABLED`.
Для автоматизации есть [отдельная инструкция](agent-delivery.md).

На обеих ветках включите **Require a pull request before merging** и
обязательный **CI result** от GitHub Actions. Право записи в `main` оставьте
владельцу. Защитите `dev` и изменения workflows до публикации из неё.
Разрешите CI репозитория запись в три пакета GHCR, проверке выпуска
достаточно чтения. Окружение Actions `staging` и облачные секреты не нужны.

| Событие | Обычный режим в сводке repository | Что выполняется |
| --- | --- | --- |
| PR в dev | `feature` | Выборочные проверки Go, frontend, Markdown и Terraform |
| Merge в dev | `integrate` | PostgreSQL, браузер, staging, сборка API, образы и манифест. При изменениях витрины также SSG и медиа |
| PR dev → main | `verify` | Сверка результата пробного слияния с успешной попыткой dev, проверка трёх digest в GHCR |
| Merge в main | `verify` | Повторная сверка для принятого дерева и запись манифеста main без пересборки |

Для локальной проверки workflows выполните `mise install --locked`, затем
`mise run workflows:lint`. Эта же задача входит в `mise run lint` и запускает
actionlint с закреплённой версией ShellCheck для команд внутри YAML.

Каждый запуск сверяет версии миграций и сканирует историю через gitleaks.
Режимы кроме `verify` также проверяют синтаксис workflows и скриптов,
сценарии выбора задач и правила выпуска. Обязательный статус **CI result**
сверяет результаты всех выбранных jobs. Публикация образов начинается после
этого статуса. При ошибке публикации весь запуск считается неуспешным.

Фильтр PR сравнивает пробное слияние с базой события. Он учитывает удаления
и обе стороны переименований. Изменения Go и миграций включают тесты с
race detector, vet, gofmt, goose и govulncheck. Для витрины выполняются
typecheck, Prettier и bun audit. Для инфраструктуры работают проверки и
mock-планы Terraform. Изменения CI, инструментов и неизвестные пути
включают все группы проверок PR. [Полный фильтр](../../.github/scripts/changes.sh).

Режим `integrate` требует успешного предыдущего push в `dev` и успешного
CI для второго родителя слияния в том же репозитории. Шаг в **CI result**
фиксирует SHA базы PR и дерево пробного слияния. Если хотя бы одно значение
отличается, CI повторяет проверки. В матрице `integration` и `browser` у
каждого job свой PostgreSQL. В логах видны старт Go-тестов и ход Playwright.
Chromium устанавливается только для браузерных проверок в варианте Headless Shell.

Если дерево слияния отличается от дерева `dev`, нет подтверждённой истории
или запуск ручной, применяется `full` со всеми проверками и staging.
PR никогда не публикует образы. При синхронизации открытого релизного PR
проверка может ждать завершения найденного запуска `dev` около семи минут.
Неудачная попытка, пропущенный staging, недоступный артефакт или digest
блокируют `verify`. Проверьте лог **Verify dev release**. Если артефакт
истёк или перезапущена лишь часть jobs, выберите **Re-run all jobs**
для исходного push в `dev`, затем повторите CI релизного PR.
Для независимого полного прогона выберите **Actions → CI → Run workflow**.

После установки инструментов CI задаёт для проекта отдельные `GOMODCACHE`
и `GOCACHE` внутри `RUNNER_TEMP`. Это позволяет распаковать архивы без
конфликтов с модулями, которые mise загрузил при установке govulncheck.
У `backend` свой кэш компиляции. В матрице его сохраняет `integration`,
а `browser` только читает. Первый запуск с новым ключом прогревает кэш.

Bun восстанавливает кэш пакетов и выполняет `bun install --frozen-lockfile`.
Провайдеры Terraform кэшируются по платформе и контрольным суммам lock-файла.
Сравнивайте время и попадания в кэш для одинаковых режимов CI.

## Артефакты CI

После staging CI передаёт те же три бинарника через `linux-amd64-<SHA>`
в job `images`. Для каждого [сервиса](../../.github/api-services.txt)
ключ кэша GHCR учитывает бинарник, Dockerfile и digest базового образа.
CI сравнивает файл `/app/server` из образа с проверенным бинарником.
Тег образа содержит SHA сборки, обычно из `dev`. В production передаётся
digest. Срок хранения бинарников и `frontend-<SHA>` с собранной статикой
составляет семь дней. Yandex собирает витрину отдельно из Git с актуальным
снимком каталога.

Артефакт `api-release-<run_id>-<run_attempt>` хранится 30 дней.
В `api-release.json` версии 2 записаны `commit`, дерево `tree`, версии
`migrations` и карта `images` с тремя GHCR-ссылками по digest. При продвижении
в `main` поле `commit` содержит SHA принятого слияния, а `source` сохраняет
исходный SHA, ID и номер попытки CI ветки `dev`. Ссылки на образы остаются
прежними. [Обоснование](../decisions/0018-ci-promotion.md).

## Порядок релиза

При включённом GitOps действуют [правила автоматического выпуска](agent-delivery.md#автоматический-выпуск).
Далее описан ручной режим.

Миграции запускает владелец из доверенной среды с отдельной ролью мигратора.
Команды bootstrap, миграций Aiven и выпуска в Cloud Run — в [руководстве GCP](gcp.md).
После подключения Workload Identity Federation образы можно выкладывать через
[Deploy Cloud Run](gcp.md#автоматизация-деплоя-из-github).

1. Выбрать успешный SHA/digest; просмотреть новые SQL и определить целевые версии
   обоих наборов миграций. Сделать backup и иметь проверенное восстановление.
2. Проверить `status` в `migrations/catalog`, затем `migrations/requests`.
   Использовать раздельные таблицы `catalog.goose_db_version` и
   `requests.goose_db_version` и сначала корректный bootstrap схем/ролей.
3. Применить до выбранных версий через `up-to` (каталог, затем заявки),
   убедиться в успехе и повторно проверить status. Один оператор одновременно.
4. Вручную развернуть изменившиеся API по выбранным digest, затем совместимую
   сборку витрины. Для выпуска только витрины использовать действующие API.
   Если миграция не прошла, остановить релиз и разобраться, не обновлять API.
5. Проверить ключевые сценарии и сохранить запись о выкладке.

В записи укажи окружение, время, результат проверки, SHA применённой конфигурации
Terraform, ссылки на действующие образы из `terraform output -json service_images`,
фактические версии миграций обеих схем и SHA-256 архива витрины со ссылкой на её
workflow. При частичной выкладке запиши фактическое состояние каждого компонента.

Обновления схем должны поддерживать работающую старую ревизию API: сначала
добавление совместимых полей/таблиц, затем новый код, удаление старого — отдельным
релизом. Для несовместимой миграции согласовать окно обслуживания.
Возврат старого image не откатывает БД. `down` автоматически не выполнять;
выбор между исправляющей миграцией и восстановлением требует отдельной оценки.

## Маршруты API Gateway

Правила API идут перед маршрутами статики. Для каждого префикса настройте точный
путь и вариант со звёздочкой. Целевой адрес содержит HTTPS URL сервиса и исходный путь.

| Префикс в порядке проверки | Сервис |
| --- | --- |
| `/api/admin/exchange` | exchange |
| `/api/admin/materials`, `/api/admin/products`, `/api/products` | catalog |
| `/api/admin`, `/api/requests` | requests |

После обновления трёх API и статики откройте настройки в админке.
Пока видна сводка, проверки выполняются при открытии и каждые 6 секунд.
Если предыдущий запрос к сервису ещё выполняется, его опрос пропускается.
Запросы GET к `/api/admin/products/ready`, `/api/admin/requests/ready` и
`/api/admin/exchange/ready` идут через эти же правила. Это публичные
псевдонимы `/ready` без данных учётной записи. Каждый сервис проверяет
соединение с PostgreSQL с таймаутом в одну секунду. Зелёный индикатор
означает HTTP 200 и статус `ready`. Время включает сеть, Gateway и проверку
БД. Доступ к бакетам эта проверка не подтверждает.

В `APP_ORIGINS` укажите точный origin витрины. После выпуска проверьте фото,
отправку и повтор заявки, вход в админку и смену статуса.
[Настройки сборки, прямые ссылки и проверка HTTP 404](static-storefront.md).

## Выпуск подбора каталога (миграция catalog 00005)

Порядок: миграция 00005 → новый catalog API → пересборка frontend.
Requests API не требует изменения. Миграция добавляет generated radius обеим
specs-таблицам, size_key шинам, два индекса и столбцы в конец проекции.
Прежние характеристики, фотографии, остатки и идентификаторы сохраняются.
Проверены старый API/snapshot с новой схемой и прежний Save в integration-тестах.

Перед миграцией нужна актуальная резервная копия локальной/целевой БД по её
обычной процедуре. Миграция транзакционная, lock_timeout=5s,
statement_timeout=30s; индексы создаются обычным CREATE INDEX. На большем
каталоге заранее оценить время и блокировки на отдельной копии. Ошибка
ожидания блокировки требует повторного запуска в подходящее окно, а не
отключения ограничений вслепую. CONCURRENTLY в эту миграцию не включён.

Откат frontend/API может оставить новые столбцы и индексы: destructive down
не требуется. Перед публикацией frontend проверить новый endpoint selection,
legacy filters, страницу каталога и snapshot. Реальный production rollout
и замеры внешней сети выполняются владельцем; агент их не выполнял.

## Переход на diameter и границы (catalog 00006–00007)

Применить полную историю до 00007, затем обновить catalog API и frontend.
00006 переименовывает физические radius в diameter, сохраняет generated-логику
и индексы; 00007 требует для известных диаметров диапазон 11–25 включительно.
Перед применением проверить `SELECT count(*) FROM catalog.product_details
WHERE radius NOT BETWEEN 11 AND 25` и сделать резервную копию. NULL допускается.
Если есть нарушения, миграция откажется; данные нужно разобрать, не исправлять
автоматически. Локальная dev уже обновлена после копии и сверки fingerprints.

Старый бинарник подбора 00005 обращается к specs.radius и требует обновления
вместе с 00006; нужен согласованный выпуск. Alias radius в представлении
сохраняет чтения проекции, но не обращения к переименованным физическим полям.
Legacy HTTP-параметры обслуживает новый backend. Requests API не меняется.

## Первый выпуск обмена XLSX

Первый выпуск выполняет владелец проекта в Cloud Shell из checkout этого PR.
Дальше GitHub Actions будет обновлять все три образа. Terraform пользуется
существующим бакетом GCS с префиксом `tireshop/production`.

1. На GitHub открой **Settings → Environments → production**. Возьми имя бакета
   из `GCP_TF_STATE_BUCKET`, а значения настроек из `GCP_TF_PRODUCTION_TFVARS`
   скопируй в свой файл `production.tfvars` в Cloud Shell. В приложенных ниже
   командах подставь имя бакета без `gs://` и путь к этому файлу.

   ```bash
   state_bucket='имя-бакета-из-GitHub'
   production_vars="$PWD/production.tfvars"
   terraform -chdir=deploy/terraform init -lockfile=readonly -backend-config="bucket=$state_bucket"
   terraform -chdir=deploy/terraform state list
   terraform -chdir=deploy/terraform output -json service_images | jq '{images: .}' > current-images.tfvars.json
   ```

   В списке state должны быть действующие Cloud Run `catalog` и `requests`.
   Если их нет, проверь бакет и Terraform workspace, прежде чем идти дальше.

2. Добавь `prepare_exchange = true` в свой `production.tfvars` и подготовь
   пустые секреты и аккаунт. Сохрани план и проверь, что он только добавляет
   ресурсы для обмена и необходимые IAM-привязки. Затем примени его.

   ```bash
   terraform -chdir=deploy/terraform plan -var-file="$production_vars" \
     -var-file="$PWD/current-images.tfvars.json" -out=prepare-exchange.tfplan
   terraform -chdir=deploy/terraform apply prepare-exchange.tfplan
   ```

3. Сделай резервную копию Aiven. Владелец БД создаёт роль `defaultdb_exchange`
   (NOLOGIN), runtime-логин `defaultdb_exchange_login` с отдельным паролем и
   схему `exchange` с владельцем `defaultdb_migrator`. Выдай логину CONNECT к
   `defaultdb` и членство в `defaultdb_exchange` с `INHERIT TRUE, SET FALSE`.
   В SQL-консоли, подключённой к `defaultdb` под владельцем базы,
   выполни один раз:

   ```sql
   BEGIN;
   CREATE ROLE defaultdb_exchange NOLOGIN NOINHERIT;
   CREATE ROLE defaultdb_exchange_login LOGIN NOINHERIT;
   GRANT defaultdb_exchange TO defaultdb_exchange_login WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;
   GRANT CONNECT ON DATABASE defaultdb TO defaultdb_exchange_login;
   CREATE SCHEMA exchange AUTHORIZATION defaultdb_migrator;
   COMMIT;
   ```

   Задай пароль логина через `\password defaultdb_exchange_login` в `psql`.
   Права внутри схемы выдаются миграцией. В Google Cloud Console открой
   **Security → Secret Manager**. В `tireshop-exchange` через **Add new version**
   добавь пароль runtime-логина, в `tireshop-exchange-token` — отдельно
   сгенерированный случайный токен. Запиши только номера версий.

   Из доверенной среды, с `PGSSLROOTCERT` и `MIGRATION_PASSWORD_FILE` как
   в [настройках Aiven](gcp.md), проверь версии и примени миграции.
   Команда ниже рассчитана на requests версии 00003.

   ```bash
   bash scripts/aiven-migrate.sh status
   bash scripts/aiven-migrate.sh status exchange
   bash scripts/aiven-migrate.sh up-to 8 3 1
   bash scripts/aiven-migrate.sh status exchange
   ```

4. Из `api-release.json` успешного CI возьми `images.catalog` и `images.exchange`.
   Перенеси эти два образа в тот же Artifact Registry, что использует CD.
   Вот пример для выпуска CI `46614757447`, с артефактом в
   `release-46614757447/api-release.json` и уже настроенным доступом Docker
   к GHCR и Artifact Registry.

   ```bash
   (
   set -euo pipefail
   registry=$(terraform -chdir=deploy/terraform output -raw registry)
   manifest=release-46614757447/api-release.json
   cp current-images.tfvars.json exchange-images.tfvars.json
   for service in catalog exchange; do
     source=$(jq -er --arg service "$service" \
       '.images[$service] // (if $service == "exchange" then .exchange_image else null end)' "$manifest")
     tag="$registry/$service:bootstrap-46614757447"
     docker pull --platform linux/amd64 "$source"
     docker tag "$source" "$tag"
     docker push "$tag"
     digest=$(docker image inspect --format '{{json .RepoDigests}}' "$tag" | \
       jq -er --arg prefix "$registry/$service@sha256:" 'map(select(startswith($prefix))) | unique | select(length == 1) | .[0]')
     jq --arg service "$service" --arg digest "$digest" '.images[$service] = $digest' \
       exchange-images.tfvars.json > next-images.tfvars.json
     mv next-images.tfvars.json exchange-images.tfvars.json
   done
   cat exchange-images.tfvars.json
   )
   ```

   Убедись, что `catalog` и `exchange` указывают на новые digest, а `requests`
   взят из действующего state. В свой `production.tfvars` добавь
   `catalog_service_url` с адресом catalog из `terraform output -json service_urls`
   и `exchange_secret_versions = { password = "1", token = "1" }`, подставив
   фактические номера. Проверь, что `requests_service_url` заполнен. Если политика
   GCP запрещает `allUsers`, добавь `"exchange"` в существующий список
   `public_without_invoker_iam`. Приложение проверяет сессию администратора.

   ```bash
   terraform -chdir=deploy/terraform plan -var-file="$production_vars" \
     -var-file="$PWD/exchange-images.tfvars.json" -out=start-exchange.tfplan
   terraform -chdir=deploy/terraform apply start-exchange.tfplan
   terraform -chdir=deploy/terraform output -json service_urls
   ```

   До применения проверь, что создаётся exchange и обновляется catalog с общим
   токеном. Exchange масштабируется от нуля до одного инстанса. HTTP-запрос запускает
   холодный инстанс. Пока он жив, worker получает CPU и между запросами.
   Очередь в Aiven сама сервис не будит. После остановки обработка продолжится
   при следующем запросе и истечении аренды незавершённой задачи.

5. После готовности API добавь маршруты `/api/admin/exchange` и
   `/api/admin/exchange/*` перед общим `/api/admin` в Gateway. Сохрани исходный
   путь, методы, тело, `Cookie`, `Origin` и `X-Admin-Request`. Внутренние
   `/internal/exchange/*` остаются на catalog и доступны exchange по HTTPS
   с токеном и сессией. Затем опубликуй витрину через workflow Yandex.
   У Gateway лимит 2,5 МБ на запрос и ответ. Проверь размеры XLSX и JSON
   предпросмотра на тестовом каталоге. Для объёмов выше лимита потребуется
   другой прокси на том же origin или отдельная схема передачи файлов.
   [Лимиты Yandex API Gateway](https://yandex.cloud/ru/docs/api-gateway/concepts/limits).
6. На тестовом окружении проверь вход, загрузку книги, появление предпросмотра,
   выбор и применение, экспорт обеих книг и отсутствие доступа без сессии.
   Для отката интерфейса верни предыдущую статику, затем при необходимости
   верни маршруты и ревизии API. Новые схемы оставь на месте. Откат кода
   сохраняет уже применённые изменения каталога.

7. На GitHub открой **Settings → Environments → production** и обнови
   `GCP_TF_PRODUCTION_TFVARS` настройками из применённого `production.tfvars`.
   Выдай действующей учётке CD те же права для новых ресурсов: Cloud Run
   Developer на `tireshop-exchange`, Service Account User на runtime-аккаунт
   `tireshop-exchange`, Secret Manager Viewer на `tireshop-exchange` и
   `tireshop-exchange-token`. Как и для двух других API, значения секретов
   читает runtime, а deploy-аккаунт читает метаданные и IAM. Открой **Actions →
   Deploy Cloud Run → Run workflow**, выбери `main`, введи успешный `ci_run_id`
   и запусти `plan`. Job summary должен показать digest всех трёх сервисов.
   Обычные релизы выкладываются тем же workflow в режиме `apply`.
   [Настройка прав CD](gcp.md#автоматизация-деплоя-из-github).

Для следующих выпусков с изменениями только интерфейса обмена достаточно
опубликовать свежую статику после успешного CI, если совместимые API уже работают.

## Выпуск редактора материалов

Применить catalog 00011, обновить catalog API и exchange (проверка HTML при
сравнении книг), подключить маршрут материалов к catalog и собрать витрину.
В админке открыть «Материалы», выбрать страницу или создать статью, сохранить
черновик, проверить предпросмотр и опубликовать. Запустить штатную публикацию
статики. Проверить /blog/, прямой адрес /blog/{slug}/ и обновлённый sitemap.
Для вложенного адреса настроить выдачу blog/{slug}/index.html через Gateway.
После снятия статьи workflow удаляет устаревший HTML внутри префикса blog/.
Проверить HTTP 404 после истечения кеша. Для возврата версии витрины использовать
архив предыдущей выкладки.

## Загрузка фотографий в Cloud Run

Для catalog с включённой загрузкой фото проверьте после выпуска режим
Request-based и минимум 0 инстансов. Загрузите тестовое фото в админке
после простоя и дождитесь появления в галерее. Пока задание ожидает обработки,
GET статуса будит обработчик и ждёт результат до двух секунд. Между запросами
Cloud Run может приостановить обработку и очистку файлов.

После 10 секунд ожидания админка показывает задержку и последнюю ошибку,
если она есть. Примерно через минуту нажмите «Проверить обработку» в той же
карточке. Файл повторно не отправляется. Задержка сама по себе не доказывает
остановку инстанса. При окончательной ошибке устраните причину и нажмите
«Повторить загрузку».

## Изображения и таблицы в материалах

1. Примените [миграцию catalog 00014](../../migrations/catalog/00014_material_photos.sql).
   Обновите catalog и exchange до выпуска админки. Оба API проверяют HTML.
   Обновлённый catalog принимает теги статей в `settings.tags` существующей
   схемы. Предыдущий API отклонит сохранение статьи с этим полем.
2. Через Gateway направьте `POST /api/admin/materials/photos` и
   `GET /api/admin/materials/photos/status/{job}` в catalog. Передайте те же
   заголовки и тело файла, что и для фотографий товара.
3. Используйте действующую конфигурацию загрузок. Проверьте запись, чтение
   и удаление `originals/materials/*` в приватном бакете `PHOTO_ORIGINAL_BUCKET`
   и запись `media/v4/materials/*` в `tireshop-product-media`. После фиксации
   результата обработчик удаляет временный оригинал. Для прерванных заданий
   и ошибок удаления настройте истечение срока хранения временных объектов
   только под `originals/materials/` с запасом для повторной обработки.
4. Пересоберите статику. В новой статье загрузите тестовое изображение,
   вставьте таблицу и проверьте черновик после повторного открытия.
   Убедитесь, что WebP открывается через CDN, исходник удалён, галерея
   товара не изменилась. После публикации сверьте страницу с предпросмотром.

[Обоснование хранения и прав](../decisions/0019-material-media.md).

## Удаление фотографий товаров

Примените миграцию catalog 00012 до выкладки нового catalog API. Перед
включением удаления в админке проверьте конфигурацию обработчика фотографий
и право `s3:DeleteObject` на `media/v4/*` в бакете `tireshop-product-media`
и `originals/*` в приватном бакете загрузок.
Обработчик запускается с действующей конфигурацией загрузки фотографий.
Если конфигурация отключена, PostgreSQL хранит задания до запуска обработчика.

На тестовом товаре удалите фото и сохраните карточку. Проверьте состав
галереи через API, исчезновение задания из `catalog.photo_cleanup` и удаление
трёх вариантов напрямую из бакета. CDN может продолжать отдавать
закешированные варианты. Пересоберите статическую витрину, чтобы снимок
каталога отражал новую галерею.

## Настройки страниц и история изменений

Для выпуска примените миграцию catalog 00013, затем catalog API и requests API. В API
Gateway направьте запросы истории `GET /api/admin/materials/{slug}/history`
в catalog с теми же правилами доступа, что и список материалов. После этого
опубликуйте новую сборку админки и витрины.

Для проверки сохраните черновик «Контактов», откройте историю и сверьте автора
и версию. Опубликуйте страницу, пересоберите витрину из свежего снимка и
проверьте карточки, телефонные ссылки и адреса мессенджеров на /contacts/.
Для «О нас» проверьте порядок тегов на /about/.

## Автоматическое обновление витрины

Включите переменную репозитория `YANDEX_STATIC_DEPLOY_ENABLED=true` и настройте
существующие параметры сборки и бакета из workflow `yandex-static.yml`.
После push в main и каждый час на 17-й минуте UTC Actions сверяет публичный
снимок с publication.json в Yandex Object Storage. Ручной запуск без флага
content_refresh полностью пересобирает сайт и сохраняет архив выпуска.

Для немедленного запуска создайте fine-grained GitHub token для репозитория
dr-aw/tireshop с разрешением Actions: write. Сохраните значение в GCP Secret
Manager. В production.tfvars и в GCP_TF_PRODUCTION_TFVARS укажите
`storefront_dispatch_secret = "имя-секрета"`. Примените изменение инфраструктуры
с текущими образами, затем выпустите catalog. Terraform даёт его сервисному
аккаунту право читать секрет. Значение токена остаётся в Secret Manager.

После подтверждённой записи товара, готовности фотографии, публикации или
отзыва материала и применения пакета XLSX каталог запрашивает запуск workflow
на main. Ошибка вызова GitHub фиксируется в логах catalog. Часовая сверка
подхватит сохранённые изменения, включая прямые правки в БД.
GitHub последовательно публикует снимки и может объединить ожидающие запуски.

При совпадении входов сборки, снимка, origin и адреса медиа workflow завершает
сверку до установки инструментов. При новом снимке достаточно Bun для рендера
изменившихся страниц. Полный рендер дополнительно устанавливает Node и Vite.
В CI TypeScript проверяется один раз при frontend lint. Проверки снимков и
варианта с другим адресом медиа собирают страницы во временных каталогах.

При тех же входах сборки, origin и адресе медиа сборщик использует шаблоны
предыдущей публикации и сравнивает входные данные страниц. Он генерирует
изменившиеся HTML и sitemap, удаляет устаревшие страницы товаров, блога и
каталога. После сбоя во время загрузки следующая сверка полностью
восстанавливает витрину. Успех фиксирует publication.json в конце загрузки.
Для прямых ссылок на статьи задайте в Gateway GET /blog/{slug}/ к объекту
blog/{slug}/index.html с той же конфигурацией бакета, что у страницы блога.

В спецификации шлюза добавьте под `paths`:

```yaml
  /blog/{slug}:
    get:
      parameters:
        - name: slug
          in: path
          required: true
          schema:
            type: string
      x-yc-apigateway-integration:
        type: object_storage
        bucket: tireshop-frontend-01
        object: 'blog/{slug}/index.html'
        error_object:
          object: 404.html
          statusCode: 404
        service_account_id: aje9cmgqvh98no7k8ipt
```
