# tireshop

Магазин шин, дисков и аккумуляторов с каталогом, корзиной и админкой `/administrator`.
Покупатель отправляет заявку, сотрудник обрабатывает её. Онлайн-оплаты нет.
[Первая поставка АКБ](docs/guides/batteries.md) включает подготовку фотографий,
разовую загрузку и проверку витрины.
В разделе «Каталог и остатки» администратор может
[закрепить товары в начале витрины](docs/guides/development.md#порядок-витрины).
В разделе «Продажи» сотрудники оформляют продажи вне сайта.
[Порядок списания](docs/guides/development.md#админ-панель) и [учёт продаж](docs/decisions/0013-sales.md).
[Финансы](docs/guides/development.md#финансы) объединяют выручку продаж и журнал расходов.
[Задачи](docs/guides/development.md#задачи-долги-и-календарь) включают
общие дела сотрудников, долги покупателей и календарь с сальдо за каждый день.

В колокольчике видны входы, новые заявки и [выпуски](docs/guides/releases.md#уведомление-о-выпуске).
Номер версии открывает историю изменений последних пяти сборок.

[Подключение GitOps](docs/guides/gitops.md) · [Этапы CI/CD](CI-CD.md) · [Импорт Yandex Cloud](docs/guides/yandex.md)

Адреса API и шлюза хранятся в [services.json](deploy/environments/services.json).
Команда `mise run gateway:render` собирает [спецификацию Yandex Gateway](docs/guides/gateway-revisions.md)
в `build/gateway.yaml`. Для [сверки шлюза с Git](docs/guides/gateway-revisions.md#сверить-шлюз-с-git)
запустите **Check Yandex Gateway** на main. Режим `setup` готовит команды
для [Terraform в Yandex Cloud Shell](deploy/yandex/access/main.tf).
Режим `drift` работает без постоянного ключа. Обновление шлюза пока ручное.

## Архитектура и инструменты

| Компонент | Для чего используется |
| --- | --- |
| Go: `catalog` | Товары, цены, остатки и API каталога |
| Go: `exchange` | Обмен каталогом через две книги XLSX, сравнение и подтверждение изменений |
| Go: `requests` | Продажи, расходы, заявки, дела, долги, уведомления и авторизация сотрудников |
| PostgreSQL | Общая БД с отдельными схемами и правами сервисов |
| React + TypeScript | Витрина и админка; frontend поставляется как статика |
| Bun + Vite | Установка frontend-зависимостей и сборка HTML/CSS/JS |
| goose | Версионируемые SQL-миграции отдельно от запуска API |
| mise | Версии инструментов в `mise.toml`/`mise.lock`, команды проекта |
| Docker Compose | Локальная PostgreSQL и Linux dev container |
| GitHub Actions + GHCR | Проверки и публикация образов трёх сервисов |
| Yandex Object Storage + Cloud Run + Aiven | Статика, три API и PostgreSQL соответственно |

Каждый API запускается независимо и изменяет только свои данные. Для проверки
цены заявки читают ограниченное SQL-представление каталога. Backend проверяет
цены и права, атомарно сохраняет заявки и защищает от повторной отправки.
Обоснования — в [архитектурных решениях](docs/decisions/).

Для работы с Codex, Claude Code, T3 Code с телефона и Gemini CLI см.
[запуск агентного окружения](docs/guides/environment.md#запуск-агентного-окружения).

## Локальный запуск

Нужны Docker/Compose и Zed или VS Code с Dev Containers. На хосте из корня проекта
однократно подготовить секреты и контейнеры (существующие пароли сохраняются):

```bash
mkdir -p ../tireshop-secrets
chmod 700 ../tireshop-secrets
(umask 077; set -C; openssl rand -hex 32 > ../tireshop-secrets/postgres_password)
bash scripts/create-runtime-secrets.sh
docker compose up -d --build dev
```

Для обоих редакторов укажите [два локальных файла для dev](docs/guides/environment.md#работа-с-vs-code-и-ограничения).
В Zed выберите **Open in Container** и [установите языковые серверы](docs/guides/environment.md#zed-на-mac-с-lighter).
В VS Code выберите **Dev Containers: Reopen in Container**.
Из терминала хоста можно войти в запущенный сервис через `docker compose exec dev bash`.
В контейнере выполните команды подготовки и запуска.

```bash
mise install --locked
mise run frontend:install
mise run db:bootstrap
mise run db:migrate
mise run db:runtime
mise run db:seed
mise run dev
```

Открыть <http://127.0.0.1:5173>. Для ежедневного запуска
достаточно `mise run dev`; после изменения Go-кода перезапустить эту команду.
В админке на вкладке «Обмен XLSX» можно сравнить книгу одной категории
с каталогом или скачать обе книги из одного текущего снимка. [Подключение обмена](docs/guides/development.md#обмен-каталогом-через-xlsx).
Для существующей БД со сменённым паролем нужна
[отдельная процедура](docs/guides/environment.md#локальные-секреты).
Не использовать `docker compose down -v`: это удалит данные.

Проверки внутри контейнера:

```bash
mise run test
mise run lint
mise run build
mise run test:browser
mise run test:staging
```

Браузерные проверки используют временную БД. Staging запускает три отдельных
API, собирает витрину из снимка каталога и проверяет заявку и экспорт XLSX.
[Создание администратора, импорт и обслуживание](docs/guides/development.md).

Перед сборкой запускаются `govulncheck` и `bun audit`. Отдельный запуск
после установки инструментов и пакетов — `mise run security`. Нужна сеть.
После изменения SQL выполните `mise run db:migrate` и перезапустите `mise run dev`.

В `lint` входит [проверка документации](docs/guides/development.md#проверка-документации).
Отдельно её запускает `mise run docs:lint`. При первом запуске Vale скачает
правила. Для проверки внешних сайтов выполните `mise run docs:external`.

Продажу по описанию открывают из журнала или кнопкой «Добавить доход»
в [финансах](docs/guides/development.md#финансы).
[Безопасность, сеансы и рекомендации по OWASP Top 10](OWASP.md).

## Резервные копии

Перед первой копией PostgreSQL владелец на Mac один раз
[создаёт логин backup в Aiven](docs/guides/backups.md#логин-backup-в-aiven)
и [сохраняет пароль в Secret Manager](docs/guides/backups.md#подготовить-google-cloud).
При запущенном Docker команда `bash scripts/backup.sh create` из корня проекта
[сохраняет локальную копию и проверяет восстановление](docs/guides/backups.md#создать-копию).
Для [автоматических копий в Google Cloud](docs/guides/backups.md#пробный-запуск-в-google-cloud)
соберите Job командой `mise run backup:prepare` в dev container и проверьте
восстановление на Mac. Затем [включите расписание](docs/guides/backups.md#расписание-и-контроль)
командой `bash deploy/backup/production.sh schedule` и введите адрес для писем об ошибках.

## Публикация

[Подготовка версии и выбор тега](docs/guides/releases.md) ·
[История выпусков](CHANGELOG.md) · [Этапы и переключатели](CI-CD.md)

После подключения [агентного выпуска](docs/guides/agent-delivery.md) задача
из Actions → Agent task проходит независимое ревью, CI и staging.
Владелец проверяет сводку и сливает релизный PR в `main`.

[Подключение Grafana Cloud и почтовых алертов](docs/guides/monitoring.md).
Конфигурация хранится в `deploy/monitoring`. Проверка без облачных ключей —
`mise run infra:check`. Для публикации предусмотрен отдельный Deploy monitoring.

Без GitHub App откройте и проверьте PR в `dev`, затем выполните merge commit.
Дождитесь успешного CI на `dev`, включая staging и публикацию образов в GHCR.
Откройте и проверьте PR `dev → main`, снова выберите merge commit.
При совпадении дерева CI на `main` сохранит проверенные digest в манифесте выпуска.
Workflow Yandex сохраняет архив сборки витрины.

### Архитектура деплоя

Система релизов связывает версию приложения, коммит, digest образов и
целевые версии схем. Тег `vX.Y.Z` обозначает проверенную сборку. При
включённом GitOps тег `production/<SHA>` фиксирует цель выкладки, а
статус `production/cloud-run` показывает результат проверки API.

```text
GitHub Actions → CI и staging → манифест релиза → GHCR
                                ↓
                  Deploy Cloud Run через WIF
                                ↓
           Artifact Registry и Terraform plan
                                ↓
  Cloud Run Job → Secret Manager → три схемы в Aiven
                                ↓
          Terraform apply → три API Cloud Run
                                ↓
       /ready и ревизии через Yandex API Gateway
                                ↓
         Статика → Yandex Object Storage
```

Для сборки [образа мигратора](docs/guides/migration-job.md) выполните
`mise run migrator:prepare` из проверенной версии проекта. Архив для Docker
появится в `build/migrator-linux-amd64.tar.gz`. После сборки образа на хосте
выполните `bash deploy/migrator/demo.sh` из той же копии для
[первого запуска без БД](docs/guides/migration-job.md#быстрый-запуск-в-cloud-run).
Для [production через Terraform](docs/guides/migration-job.md#5-production-через-terraform) владелец на хосте
выполняет `bash deploy/migrator/production.sh prepare`. Первый запуск Job
проверяет доступ к Aiven только для чтения. Владелец отдельно разрешает
миграции и выдаёт доступ для CD. Затем можно [подключить Cloud Build](docs/guides/migrator-cloud-build.md).
При изменении SQL он использует готовую базу с Goose и после одобрения
в GCP обновляет образ Job без запуска миграций.
GitHub запускает готовую Job без пароля БД. По расписанию Actions проверяет
расхождения инфраструктуры без запуска миграций. До подключения GitOps
миграции и выкладку API выполняет владелец, публикация статики независима.

## Документация проекта

- [План и открытые проверки](PLANS.md) · [Правила работы](AGENTS.md) · [Окружение и секреты](docs/guides/environment.md)
- [Контракт каталога](docs/contracts/catalog.md) · [Заявки](docs/contracts/requests.md) · [Админка](docs/contracts/administrator.md) · [Обмен XLSX](docs/contracts/exchange.md)
- [Архитектурные решения](docs/decisions/) · [Замеры подбора](docs/reports/storefront-selection-performance.md)
- [Редактор материалов, изображения и таблицы](docs/guides/development.md#редактор-материалов)
- [Проверки после выпуска](docs/guides/deployment.md#проверки-после-выпуска)
- [Формат HTML для XLSX и автогенерации](docs/contracts/catalog.md#материалы-и-html-для-автогенерации)
- [CI и порядок релиза](docs/guides/deployment.md)
- [Cloud Run, Aiven и хранилище фото](docs/guides/gcp.md)
- [Выкладка API через GitHub Actions](docs/guides/gcp.md#автоматизация-деплоя-из-github)
- [Настройки Cloud Run без смены образов](docs/guides/gcp.md#настройки-cloud-run-без-смены-образов)
- [Сборка витрины, маршруты и обновление снимка](docs/guides/static-storefront.md)
