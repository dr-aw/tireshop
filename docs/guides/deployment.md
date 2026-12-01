# CI и выпуск магазина

## Проверки GitHub Actions

Файл `.github/workflows/ci.yml` запускается на **push в main**, включая merge,
и вручную через Actions → CI → Run workflow. Push в dev и PR сами по себе
его не запускают. Публикация образов разрешена только из main.

Job `repository` сравнивает checkout с последним успешным запуском этого workflow
в main через GitHub API (`actions:read`). Поэтому изменения из отменённого или
упавшего push также попадут в проверки. При отсутствии успешной базы, ошибке API,
переписанной истории и ручном запуске выполняется полный набор. Фильтр учитывает
все commits, удаления и оба пути rename; неизвестные файлы включают полный набор.
Набор выбранных проверок виден в summary job `repository`.

| Изменения | Проверки и сборки |
| --- | --- |
| Любой push | История Git через gitleaks с redaction, shell syntax, тесты CI-фильтра |
| Markdown, `.rumdl.toml` | Markdown lint |
| `frontend/`, скрипты сборки витрины и обработки media | Frontend lint/typecheck/build, PostgreSQL integration и browser; без Go-образов |
| `cmd/`, `internal/`, Go dependencies, миграции, bootstrap Aiven, прочие `scripts/` | Go test/race/lint, миграции и bootstrap; frontend lint/build, integration/browser; три Go-образа |
| `deploy/terraform/` | Только Terraform fmt/init/validate и mock plans, без cloud credentials |
| Dockerfile, Compose, `.devcontainer/`, `.dockerignore`, mise config/lock, `.github/`, `.env.example`, `.gitignore` | Полный набор и три Go-образа |
| `docs/contracts/` | Проверки обоих компонентов, Markdown и оба образа |
| Неизвестные пути | Полный набор и три Go-образа |

Job `checks` с PostgreSQL запускается только для изменений приложения.
Браузерные тесты frontend используют настоящие Go API и временную синтетическую
БД: Go в этих тестах нужен, даже когда production-образы не собираются.
Миграции применяются только к новой тестовой БД и проверяются повторно.
Job `infrastructure` запускается отдельно по своему фильтру.
Каждый job устанавливает нужный набор locked tools из общего профиля mise;
профиль agent в CI не используется. Повторная обычная Go-сборка перед portable
Linux-сборкой удалена: CI компилирует release executable один раз.

Артефакты хранятся семь дней: `linux-amd64-<commit SHA>` содержит три Go executable
и создаётся только при backend-сборке, `frontend-<commit SHA>` — `frontend/dist`
при frontend-сборке. Workflow публикации в Yandex собирает frontend самостоятельно из Git.
Только после успеха необходимых проверок job `images` упаковывает executable
в минимальные non-root images и публикует образы
`ghcr.io/<owner>/<repo>/catalog:<SHA>`, `ghcr.io/<owner>/<repo>/requests:<SHA>` и `ghcr.io/<owner>/<repo>/exchange:<SHA>`.
Digest каждого — в job summary.
Образы не содержат исходников, toolchain, `.local` или секретов.

После публикации образов CI сохраняет артефакт
`api-release-<run_id>-<run_attempt>` на 30 дней. В `api-release.json`
поля `schema_version` (сейчас 1), `commit` (полный SHA) и `images`
(объект с ключами `catalog` и `requests`). Значение каждого ключа —
полная ссылка GHCR с `@sha256:…`. Поле `exchange_image` содержит такую же ссылку
для exchange. Для переноса образов используй манифест
из успешной попытки выбранного запуска CI.

После frontend-only изменения новых API images с SHA этого commit не будет:
сохраняются предыдущие проверенные API digest, обновляется только frontend.
Аналогично Terraform-only правка не требует новых образов. Для принудительной
пересборки (например, при обновлении runtime base tag) выбрать Run workflow
в main: он выполняет полный набор и публикует все три образа.

## Порядок релиза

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
| `/api/admin/products`, `/api/products` | catalog |
| `/api/admin`, `/api/requests` | requests |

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

Для существующей схемы Aiven + Cloud Run + Yandex API Gateway выпускай exchange
третьим сервисом. CI уже публикует образ exchange и записывает его digest в
`exchange_image` в `api-release.json`. Terraform и Deploy Cloud Run пока
управляют только catalog и requests. Перед первым выпуском добавь exchange
и общий секрет в Terraform отдельным инфраструктурным изменением. Проверь
план создания exchange и обновления catalog с монтированием токена. Для
первого выпуска используй этот план, а дальнейшее продвижение образа exchange
подключи к workflow отдельно.

1. После merge в main дождись успешного CI и возьми образы catalog и exchange из
   одного манифеста. Перенеси их в Artifact Registry по digest по процедуре из
   [руководства GCP](gcp.md#автоматизация-деплоя-из-github).
2. Сделай резервную копию Aiven. Владелец БД создаёт роль `defaultdb_exchange`
   (NOLOGIN), runtime-логин `defaultdb_exchange_login` с отдельным паролем и
   схему `exchange` с владельцем `defaultdb_migrator`. Выдай логину CONNECT к
   `defaultdb` и членство в `defaultdb_exchange` с `INHERIT TRUE, SET FALSE`.
   Права внутри схемы выдают миграции. Для действующей базы используй отдельное
   добавление этих объектов, полная инициализация Aiven рассчитана на пустую БД.
3. Из доверенной среды с ролью мигратора примени catalog до 00008
   (`bash scripts/aiven-migrate.sh up-to 8 3`, если requests на 00003) и
   exchange до 00001. Текущий скрипт охватывает catalog и requests.
   Для exchange используй тот же TLS и миграционный логин с
   `options='-c role=defaultdb_migrator'`. В доверенной оболочке с настроенными
   `GOOSE_DRIVER`, `GOOSE_DBSTRING` и паролем из файла выполни:

   ```sh
   mise exec -- goose -env none -dir migrations/exchange -table exchange.goose_db_version status
   mise exec -- goose -env none -dir migrations/exchange -table exchange.goose_db_version up-to 1
   mise exec -- goose -env none -dir migrations/exchange -table exchange.goose_db_version status
   ```

4. В Cloud Run обнови catalog и затем разверни exchange. Для exchange укажи
   `APP_ENV=production`, `HTTP_ADDR=0.0.0.0:10000`, параметры Aiven
   `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER=defaultdb_exchange_login` и
   путь к файлу CA в `PGSSLROOTCERT`. Укажи фактические HTTPS origin админки
   в `APP_ORIGINS`, базовый HTTPS URL catalog в `EXCHANGE_CATALOG_URL` и
   полный URL `/api/admin/session` сервиса requests в `ADMIN_SESSION_URL`.
   Смонтируй пароль из Secret Manager через `EXCHANGE_PASSWORD_FILE` и одну
   версию общего токена через `EXCHANGE_TOKEN_FILE` в catalog и exchange.
   Дай сервисным аккаунтам доступ к нужным версиям секретов. Для exchange
   начни с одного минимального и одного максимального инстанса, instance-based
   billing и проверки запуска по `/ready`. Воркер разбирает очередь и между
   HTTP-запросами. [Настройки CPU и биллинга Cloud Run](https://docs.cloud.google.com/run/docs/configuring/billing-settings).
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

Для следующих выпусков с изменениями только интерфейса обмена достаточно
опубликовать свежую статику после успешного CI, если совместимые API уже работают.
