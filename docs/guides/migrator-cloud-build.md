# Сборка мигратора в Cloud Build

После [первой настройки Job](migration-job.md#5-production-через-terraform)
и перехода в режим `release` можно перенести сборку с Mac в GCP. При изменении
SQL разработчик добавляет миграцию и обновляет целевую версию в
[production.json](../../deploy/environments/production.json). Cloud Build
собирает образ, владелец одобряет его в GCP. **Смена образа не запускает SQL.**
До включения [GitOps](gitops.md) Job запускает владелец в согласованное окно.

## Один раз подключить GitHub

1. Влейте PR с мигратором в `dev` через **Create a merge commit**. Дождитесь
   зелёного CI на push в `dev`, включая **images**. Подключите триггеры
   до слияния `dev → main`, чтобы они получили первый push.
2. На Mac проверьте аккаунт владельца. Если ранее отозвали доступ, выполните
   `gcloud auth login` для CLI и `gcloud auth application-default login` для
   Terraform. Включите API.

   ```bash
   gcloud services enable cloudbuild.googleapis.com --project=tireshop-513806
   ```

3. В проекте `tireshop-513806` откройте **Cloud Build → Repositories → 2nd gen**.
   [Подключите GitHub](https://docs.cloud.google.com/build/docs/automating-builds/github/connect-repo-github)
   в регионе `europe-west4`. Назовите соединение `tireshop-github`.
   При установке Google Cloud Build GitHub App выберите только `dr-aw/tireshop`.
   Нажмите **Link repository**, свяжите этот репозиторий под именем
   `dr-aw-tireshop`. Если имена другие, подставьте их в команды ниже.
   Доступ GitHub App к исходникам нужен независимо от App для автоматизации PR.
4. Проверьте связь и запустите [скрипт владельца](../../deploy/migrator/production.sh)
   из корня проверенной рабочей копии на Mac.

   ```bash
   gcloud builds repositories list --project=tireshop-513806 \
     --region=europe-west4 --connection=tireshop-github
   bash deploy/migrator/production.sh cloud-build tireshop-github dr-aw-tireshop
   ```

5. Сверьте план перед `yes`. Ожидаются два региональных триггера, два
   сервисных аккаунта, IAM, репозиторий `migration-base` и управление API.
   Существующие Job, digest, пароль и CA должны сохраниться. Не подтверждайте
   замену Job или выдачу доступа к секретам сборщикам. Проверьте итоговые
   права с учётом наследования от проекта. Для одобрения нужна роль
   `roles/cloudbuild.builds.approver` или соответствующее разрешение.
   Учитывайте стоимость сборок, хранения образов и логов.

Подключение GitHub остаётся под управлением владельца. [Terraform](../../deploy/migrator/cloud-build.tf)
хранит идентификатор репозитория в прежнем state мигратора. После настройки
можно отозвать локальные сессии через `gcloud auth revoke` и
`gcloud auth application-default revoke`. Облачные триггеры используют
свои сервисные аккаунты.

## Первый выпуск и следующие изменения SQL

Перед слиянием проверьте [последствия push в main](../../CI-CD.md). Он
запускает выпуск версии после успешного CI. При включённом
`YANDEX_STATIC_DEPLOY_ENABLED` без GitOps витрина может опубликоваться сразу.
Для проверки Cloud Build включать `GITOPS_ENABLED` не требуется.

1. Слейте проверенный PR `dev → main` через **Create a merge commit**.
   При первом переходе изменился Dockerfile, поэтому у действующей Job
   старый хеш даже при тех же SQL. В Cloud Build в регионе `europe-west4`
   найдите два запуска для SHA нового коммита **main**.
2. Дождитесь успеха **tireshop-migration-build** и GitHub Actions **CI**
   на push того же SHA. При первой сборке в логах возможен промах кеша
   при загрузке `migration-base/runtime`. Далее [сборщик](../../deploy/migrator/cloud-build.sh)
   использует базу по digest, добавляет SQL, цели и хеш, проверяет образ
   без сети и публикует `migrations/migrator:<SHA>`. При изменениях только
   SQL новая установка PostgreSQL-клиента и загрузка Goose не нужны.
3. Проверьте изменения SQL, скриптов и Dockerfile, SHA, digest в результатах
   сборки и хеш из строки `Validated`. В **Cloud Build → Approvals**
   [одобрите](https://docs.cloud.google.com/build/docs/securing-builds/gate-builds-on-approval)
   **tireshop-migration-approve** для этого SHA. Оба запуска создаются
   одновременно. Раннее одобрение завершится ошибкой, если CI или сборка
   ещё не готовы. После одобрения Bun 1.5 выполняет встроенный в триггер
   код из `promote.mjs` в каталоге `/tmp`. Образ закреплён по digest в
   [Terraform](../../deploy/migrator/cloud-build.tf).
4. После успеха сравните digest и `MIGRATION_BUNDLE` в Cloud Run →
   Jobs → `tireshop-migrator` с результатом сборки. Версии секретов и
   сервисный аккаунт должны остаться прежними. Для первой сверки повторите
   команду `cloud-build` из шага подключения. Допустимо обновление outputs
   Terraform. План не должен менять ресурсы или возвращать старый образ.

При следующих изменениях миграций повторяйте только выпуск и одобрение.
Если входы прежние, Job уже готова. Изменение любого раздела
`mise.lock` может запустить лишнюю сборку, но ключ базы учитывает из него
только контрольную сумму Goose для Linux x64.

## Ошибки и пауза

- Если push пропущен или main ушёл вперёд, отклоните старое одобрение.
  В Cloud Build → Triggers вручную запустите **tireshop-migration-build**
  на текущей ветке `main`, затем **tireshop-migration-approve** для неё.
  Если не удалось только одобрение, повторите второй запуск. Проверка
  использует публичный GitHub API. При недоступности API дождитесь восстановления.
- С GitOps CD ждёт подходящую Job до десяти минут. При таймауте запуск
  миграций и обновление API блокируются. После одобрения повторите CI для
  текущего main. Если Job уже запускалась, сначала проверьте её Execution
  и [результат по схемам](migration-job.md#6-проверить-выпуск-и-повтор).
- Для паузы выполните на Mac `bash deploy/migrator/production.sh pause`.
  Оба триггера отключатся, аккаунт обновления потеряет права менять Job и
  назначать её сервисный аккаунт. Проверьте и отмените уже созданные
  запросы и активные сборки отдельно. Пауза сохраняет образ и право CD
  запускать Job. Для остановки автовыпуска отключите также `GITOPS_ENABLED`.
- Для ручной замены образа или ротации секретов пройдите этапы с
  [check](migration-job.md#указать-версии-и-проверить-подключение) до
  `release`. Команда `cloud-build` снова включает триггеры. Изменения
  самого Terraform и [кода одобрения](../../deploy/migrator/promote.mjs)
  применяйте той же командой после проверки. Уже выполненный SQL исправляйте
  новой совместимой миграцией.

[Разделение прав и границы доверия](../decisions/0025-migrator-cloud-build.md)
