# CI/CD по этапам

**Без GitHub App** владелец открывает, проверяет и сливает оба PR через
**Create a merge commit**. Перед слиянием нужен зелёный **CI result**.
Перед открытием PR в `main` дождитесь успеха всего CI на `dev`, включая **images**.
Обычный push в ветку задачи без PR этот CI не запускает.

✅ выполняется · ❌ пропускается · 🔎 зависит от изменённых файлов · ⚙️ требует включения

| Проверка или действие | PR в dev | Push dev | PR dev → main | Push main |
| --- | :---: | :---: | :---: | :---: |
| Режим в сводке `repository` | `feature` | `integrate` | `verify` | `verify` |
| Поиск секретов и сверка версий миграций | ✅ | ✅ | ✅ | ✅ |
| Номер версии и русское описание | ✅ | ✅ | ✅ | ✅ |
| Рост версии и неизменность истории выпусков | ❌ | ❌ | ✅ | ✅ |
| Проверка workflows и скриптов CI | ✅ | ✅ | ❌ | ❌ |
| Go-тесты с race detector, lint, govulncheck | 🔎 | ❌ | ❌ | ❌ |
| TypeScript, Prettier, bun audit | 🔎 | ❌ | ❌ | ❌ |
| Текст, ссылки и доступность страниц документации | 🔎 | ❌ | ❌ | ❌ |
| Проверки Terraform без облака | 🔎 | ❌ | ❌ | ❌ |
| [Сравнение маршрутов Gateway](docs/guides/gateway-revisions.md#сверить-шлюз-с-git) в сводке PR без доступа к облаку | 🔎 | ❌ | ❌ | ❌ |
| Сборка витрины, тесты SSG и медиа | ❌ | 🔎 | ❌ | ❌ |
| Миграции тестовой PostgreSQL и API-тесты | ❌ | ✅ | ❌ | ❌ |
| Playwright с настоящими API в отдельной БД | ❌ | ✅ | ❌ | ❌ |
| Сборка трёх API и временный staging с витриной | ❌ | ✅ | ❌ | ❌ |
| Сверка дерева Git с уже проверенным | ❌ | ✅ | ✅ | ✅ |
| Проверка staging и digest из манифеста dev | ❌ | ❌ | ✅ | ✅ |
| Итоговый статус **CI result** | ✅ | ✅ | ✅ | ✅ |
| Публикация или повторное использование образов GHCR | ❌ | ✅ | ❌ | ❌ |
| Сохранение `api-release.json` для текущего SHA | ❌ | ✅ | ❌ | ✅ |
| Автослияние агентского PR в dev | ⚙️ | ❌ | ❌ | ❌ |
| Создание или обновление релизного PR | ❌ | ⚙️ | ❌ | ❌ |
| Тег `vX.Y.Z` и GitHub Release после успешного CI | ❌ | ❌ | ❌ | ✅ |
| Сборка мигратора и одобрение образа в Cloud Build при изменении входов | ❌ | ❌ | ❌ | ⚙️ |
| Тег `production/<SHA>`, миграции production, Cloud Run, /ready и ревизии Gateway | ❌ | ❌ | ❌ | ⚙️ |
| Публикация витрины в Yandex | ❌ | ❌ | ❌ | ⚙️ |

**Когда CI повторяется.** Таблица описывает успешную цепочку с совпадающими
деревьями. Другая база или содержимое, отсутствие подтверждения предыдущих
проверок либо ручной запуск могут включить `full`. Красный staging найденного
запуска, неверный манифест или недоступный образ блокируют `verify`.

[Проверка документации](docs/guides/development.md#проверка-документации)
включается при изменении Markdown и правил проверки, а также при удалении
или переименовании файлов. Внешние сайты проверяются отдельно от CI.

**Переключатели.** Без App оставьте первые два флага выключенными или незаданными.

- `AGENT_DELIVERY_ENABLED` включает выполнение задачи, независимое ревью
  до открытия PR, исправление ошибок CI и автоматизацию PR. В `main` сливает владелец.
- [Terraform мигратора](docs/guides/migration-job.md#5-production-через-terraform) выполняет владелец. Режимы prepare, check, migrate и release управляют ресурсами и доступом. Каждый запуск Job выполняется отдельно.
- [Проверка IAM](docs/guides/migration-job.md#проверить-права-мигратора) с Mac выполняется командой `bash deploy/migrator/audit-iam.sh` без запуска Job.
- [Cloud Build](docs/guides/migrator-cloud-build.md) подключается командой `production.sh cloud-build CONNECTION REPOSITORY` после release. Сборка автоматическая, обновление Job требует одобрения в GCP. Команда `pause` отключает триггеры.
- `GITOPS_ENABLED` включает [Cloud Run Job для миграций](docs/guides/migration-job.md) и автоматический выпуск API. В ручном режиме
  для Deploy Cloud Run используйте тег версии или ID успешного CI на `main`.
- `YANDEX_STATIC_DEPLOY_ENABLED` включает автопубликацию витрины.
  С GitOps она ждёт готовности API, без него может стартовать сразу при push в `main`.
- [Check Yandex Gateway](docs/guides/gateway-revisions.md#сверить-шлюз-с-git)
  запускается вручную на `main`. Режим `setup` готовит команды Terraform
  для владельца. Для `drift` задайте переменную репозитория
  `YC_GATEWAY_CHECKER_ID` из результата Terraform.
  Оба режима работают при выключенном GitOps и не публикуют изменения.
- `RELEASE_NOTIFICATIONS_ENABLED` по умолчанию равен `true`. Для
  [уведомления о выпуске](docs/guides/releases.md#уведомление-о-выпуске)
  нужен GitOps. Задача notify получает короткоживущий токен GitHub Actions.
  Значение `false` в окружении `storefront`
  отключает уведомления о версиях, сохраняя публикацию витрины.

[Подключение GitOps, проверка готовности и откат](docs/guides/gitops.md)

- `mise run gitops:test` проверяет выпуск локально. `mise run gitops:audit` читает публичные правила GitHub.
- Все режимы Deploy Cloud Run читают [настройки](deploy/environments/cloud-run.json)
  и [адреса сервисов](deploy/environments/services.json) из Git.
  [Сверьте настройки](docs/guides/gitops.md#2-сверить-настройки-cloud-run) через `drift` на `main`.
- [Резервную копию PostgreSQL](docs/guides/backups.md) создаёт владелец на Mac через логин `backup`. Владелец отдельно [готовит секрет и бакет GCS](docs/guides/backups.md#подготовить-google-cloud). CI проверяет план без доступа к Google и восстановление на синтетических данных.
- [Выгрузкой в GCS](docs/guides/backups.md#пробный-запуск-в-google-cloud) управляет владелец через `deploy/backup/production.sh`. После проверки восстановления через `trial` или `run` режим [schedule](docs/guides/backups.md#расписание-и-контроль) включает три запуска в сутки и отдельный канал писем об ошибках. Режим `pause` приостанавливает их. Выпуск API расписание не меняет.
- **Deploy Cloud Run → readiness** проверяет публичную защиту, настройки Git,
  сборку [OpenAPI](docs/guides/gateway-revisions.md) и подтверждение владельца
  `AIVEN_RECOVERY_TESTED=true`. Действующие маршруты проверяются после выпуска API.
- **drift** проверяет план без применения. `CLOUD_RUN_DRIFT_ENABLED=true` включает проверку раз в шесть часов. С GitOps она включена автоматически. Расписание не запускает Job и не применяет план.
- `MONITORING_DRIFT_ENABLED=true` включает ежедневный план мониторинга. Витрина ежечасно сверяет ETag и размеры объектов при включённой публикации.

[Версии и changelog](docs/guides/releases.md) · [Workflow CI](.github/workflows/ci.yml) · [Порядок выпуска](docs/guides/deployment.md) · [Подключение App](docs/guides/agent-delivery.md)
