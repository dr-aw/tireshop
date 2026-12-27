# API в Google Cloud Run и PostgreSQL в Aiven

[Мониторинг Cloud Run, Grafana Cloud и почтовые алерты](monitoring.md)
выпускаются через отдельный проект Terraform и окружение GitHub.

Три Go API работают в проекте `tireshop-513806`. Рабочие сервисы находятся в
`europe-west4`, Artifact Registry и бакет фотографий — в `asia-southeast1`.
Витрина хранится в Yandex Object Storage, PostgreSQL 18 — в Aiven.
Для работающих сервисов используйте [выпуск из GitHub](#автоматизация-деплоя-из-github)
или [изменение настроек](#настройки-cloud-run-без-смены-образов).
Миграции выполняет [Cloud Run Job](migration-job.md) или владелец вручную.

Облачные команды выполняет владелец в доверенной среде, например Cloud Shell.
Доступ к Google Cloud и Aiven в dev и agent не передавайте.

## Что делает Terraform

`deploy/terraform/main.tf` описывает желаемые ресурсы. `init` скачивает provider,
`validate` проверяет структуру, `plan` показывает изменения, `apply` создаёт их.
Terraform не пересобирает приложение, не применяет SQL и не хранит значения
наших secrets. Версия CLI задаётся mise.toml/mise.lock, provider закреплён
в конфигурации и `.terraform.lock.hcl`.

При обновлении провайдера внутри Linux dev container обновлять checksums обеих
архитектур (GitHub/Cloud Shell AMD64 и локальная ARM64):

```bash
mise exec -- terraform -chdir=deploy/terraform providers lock \
  -platform=linux_amd64 -platform=linux_arm64
```

Полученный `.terraform.lock.hcl` хранить в Git. CI использует readonly lockfile.

Для нового окружения сначала подготовьте три сервисных аккаунта,
Artifact Registry и пустые секреты. До выпуска API нужны образы,
миграции, роли БД и версии секретов. На каждом этапе проверяйте план.

State — учёт созданных ресурсов, его нужно сохранять между запусками. Для
развёртывания используется приватный GCS backend с ограничением доступа,
версионированием и locking. Значения секретов не вводить в tfvars:
`sensitive` само по себе не исключает их из state. Облачные расходы после apply
включают registry/secrets и работу Cloud Run; задать Billing alerts в консоли.

## 1. Создать инфраструктуру без API

Этот раздел нужен только для первоначальной подготовки. В действующем
окружении состояние уже хранится в GCS. Не применяйте к нему начальный план.

В admin-среде открыть checkout проверенного commit и установить инструменты
по `mise install --locked`. В Cloud Shell gcloud уже есть; в другой среде
установить/авторизовать его отдельно, без скачивания service-account JSON key.
Для Terraform вне Cloud Shell обычно нужен `gcloud auth application-default login`.

```bash
gcloud config set project tireshop-513806
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com \
  --project=tireshop-513806
umask 077
mise exec -- terraform -chdir=deploy/terraform init -backend-config="bucket=STATE_BUCKET"
mise exec -- terraform -chdir=deploy/terraform validate
mise exec -- terraform -chdir=deploy/terraform plan -var=prepare_exchange=true -out=foundation.tfplan
mise exec -- terraform -chdir=deploy/terraform apply foundation.tfplan
```

Cloud Resource Manager и Service Usage включаются как начальные зависимости
до Terraform. При SERVICE_DISABLED сразу после включения подождать несколько
минут. После неуспешного apply заново выполнить plan и применить новый план:
часть API могла уже включиться. State сохранять, вручную ресурсы не удалять.
Замени `STATE_BUCKET` на имя заранее созданного приватного бакета для state.

Нужны привязанный billing account и права создавать ресурсы/API/IAM. Ошибку
permissions разбирать по конкретной операции, не выдавать runtime account Owner.
`prevent_destroy` защищает registry/secrets; Cloud Run также защищён от удаления.

## 2. Подготовить Aiven и Secret Manager

Адрес БД: `pg-2f7b3aad-snorchello-5783.g.aivencloud.com:22201`, база `defaultdb`.
Успешный DBeaver не подтверждает наличие таблиц и ограниченных ролей приложения.
До запуска сервисов требуется проверить доступные Aiven права и подготовить:

- [Схемы, роли и пароли](#подготовка-пустой-aiven-ручная-процедура) для
  catalog, requests, exchange и отдельно для мигратора.
- Миграции всех трёх схем, проверку прав, [восстановление копии](backups.md)
  и [первого администратора](#первый-администратор-магазина).

Не перенаправляйте `scripts/local-db-env.sh` в Aiven. Не запускайте SQL-файлы
с Up/Down целиком в DBeaver. До готовности схем оставьте `deploy_services=false`.

В консоли GCP Secret Manager добавить версии в созданные секреты:

| Secret | Содержимое |
| --- | --- |
| `tireshop-catalog` | Пароль `defaultdb_catalog_login` |
| `tireshop-requests` | Пароль `defaultdb_requests_login` |
| `tireshop-exchange` | Пароль `defaultdb_exchange_login` |
| `tireshop-exchange-token` | Общий случайный токен catalog и exchange |
| `tireshop-ca` | Содержимое CA PEM, скачанного из Aiven |

В `secret_versions` укажите номера версий паролей catalog и requests и CA.
Для `exchange_secret_versions` запишите номера версий `password` и `token`.
Каждый API получает свой пароль и общий CA. Пароли мигратора и администратора
магазина этим сервисам не передаются.

Aiven остаётся публичным TLS endpoint. Cloud Run по умолчанию не имеет
фиксированного исходящего IP. Для строгого Aiven allowlist потребуется отдельное
решение со стабильным egress (VPC/NAT и его стоимость), или другой хостинг;
до реальных данных явно согласовать сетевой доступ. Не считать один регион
приватной сетью. При расчёте лимита соединений Aiven учтите до четырёх
подключений на экземпляр каждого API, перекрытие ревизий, выгрузку копий,
миграции и административные подключения.

## 3. Скопировать выбранные образы в Artifact Registry

После успешного CI взять GHCR references с digest из `api-release.json`
или из job summary. Сохрани действующий digest для сервиса, который не обновляется.
Пример для catalog. Повторите для requests и exchange.

```bash
gcloud auth configure-docker asia-southeast1-docker.pkg.dev
# Заменить OWNER/REPO, DIGEST и SHA из манифеста выбранного образа.
docker pull --platform linux/amd64 ghcr.io/OWNER/REPO/catalog@sha256:DIGEST
docker tag ghcr.io/OWNER/REPO/catalog@sha256:DIGEST \
  asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/catalog:SHA
docker push asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/catalog:SHA
```

Для private GHCR отдельно авторизовать Docker read-only package credential
через `docker login --password-stdin`; не передавать токен через argv, Git или
Terraform. Права этого credential не нужны Cloud Run после копирования.
Для запуска взять **destination digest** из Artifact Registry — он может
отличаться от исходного manifest digest. Образы — linux/amd64.

## 4. Запустить API после ручных миграций

Сверьте параметры в [конфигурации](../../deploy/environments/cloud-run.json)
и [адреса](../../deploy/environments/services.json) с подготовленным окружением.
Для работы exchange нужны `prepare_exchange=true`, адреса catalog и requests
и номера версий обоих секретов. Убедитесь, что доступны также указанные в
конфигурации секреты загрузки фото и публикации витрины.

В доверенной среде владельца из `deploy/terraform` сформируйте файл параметров
и передайте отдельно три проверенных digest из Artifact Registry.
Используйте закрытый временный каталог вне Git. Команды предполагают, что
GCS backend уже инициализирован для нужного проекта.

```bash
umask 077
work=$(mktemp -d)
bash config.sh render > "$work/production.tfvars.json"
```

Подготовьте в этом каталоге `initial-images.tfvars`. Замените каждую метку
`REPLACE_WITH_DIGEST` соответствующим хешем образа.

```hcl
images = {
  catalog  = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/catalog@sha256:REPLACE_WITH_DIGEST"
  requests = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/requests@sha256:REPLACE_WITH_DIGEST"
  exchange = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/exchange@sha256:REPLACE_WITH_DIGEST"
}
```

```bash
terraform plan -var-file="$work/production.tfvars.json" -var-file="$work/initial-images.tfvars" -out="$work/release.tfplan"
```

После проверки плана примените его. Сверьте адреса и образы, затем удалите
временные файлы, включая план.

```bash
terraform apply "$work/release.tfplan"
terraform output service_urls
terraform output -json service_images
```

Cloud Run использует request-based CPU и минимум 0 экземпляров. Для catalog и
requests максимум составляет 3 экземпляра на сервис и 2 на ревизию, для
exchange оба лимита равны 1. Базовая память 512 MiB, у catalog с загрузкой
фото 2 GiB. При простое возможен холодный старт. Startup проверяет /ready,
liveness /health не зависит от доступности БД. Cloud Run резервирует некоторые
пути с окончанием z, поэтому старые /healthz и /readyz не использовать для
внешних проверок. Новые probes применять вместе с образами, содержащими эти
маршруты. Неудачный startup из-за схемы,
CA или ролей требует исправления причины, не отключения проверки сертификатов.
Лимит экземпляров при rollout и число соединений контролировать по метрикам.

API публичны для вызовов через API Gateway. IAM public invocation не даёт доступа
к административным операциям: приложение проверяет сессию, Origin и права.
Это также означает, что сторонний HTTP клиент может обращаться к публичному API;
Origin не является сетевой аутентификацией. Для защиты от злоупотреблений нужен
отдельный этап rate limiting и наблюдения перед реальными заявками.

## 5. Подключить API Gateway и проверить

Соберите [спецификацию шлюза из Git](gateway-revisions.md) и сверьте
[маршруты API](deployment.md#маршруты-api-gateway).
Проверьте POST/PUT, Set-Cookie, вход/выход и Origin.
Frontend должен обращаться к `/api` на собственном origin, без DB secrets.
[Проверьте статику и выдачу фотографий](static-storefront.md).

Первый релиз проверить на синтетике: товар/фото, повтор заявки, админка,
списание, restart/cold start. Откат — предыдущие image digest; миграции БД
автоматически не откатываются. Новые SQL должны сохранять совместимость с
работающей старой ревизией. Коммиты/push выполняет пользователь.

Справка: [Cloud Run secrets](https://docs.cloud.google.com/run/docs/configuring/services/secrets),
[Terraform resource](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/cloud_run_v2_service),
[Aiven TLS](https://aiven.io/docs/platform/concepts/tls-ssl-certificates).

## Автоматизация деплоя из GitHub

Для выпуска после merge и периодической сверки используйте
[режим GitOps](agent-delivery.md#автоматический-выпуск). Далее описан ручной запуск.

[Deploy Cloud Run](../../.github/workflows/deploy-cloud-run.yml) запускается
вручную из `main`. Для выпуска образов (`plan` и `apply`) он принимает
[тег версии](releases.md) или ID успешного CI на `main`, сверяет SHA манифеста,
проверяет Terraform-план с текущими образами, затем ищет digest каждого образа
в целевом репозитории Artifact Registry. При наличии манифеста workflow
сразу использует этот digest, иначе переносит образ и читает digest результата.
Далее Terraform строит план выпуска. Режим `plan` тоже может копировать
образы в реестр. Режим `apply` применяет сохранённый в том же запуске план и
проверяет `/ready` у каждого включённого API. Job summary содержит прежние и новые digest.

### Настройки Cloud Run без смены образов

Оба режима настройки работают при включённом GitOps и используют общую
очередь с релизами. Они не запускают миграции и публикацию витрины.

Меняй [настройки Cloud Run](../../deploy/environments/cloud-run.json) и
[адреса сервисов](../../deploy/environments/services.json) через PR. При запуске
Terraform сохраняй соседний каталог `deploy/environments` для чтения `APP_ORIGINS`.
В `runtime` хранятся имена и номера версий секретов. Их значения остаются
в Secret Manager. Образы workflow получает отдельно. Перед изменениями
[проверь drift](gitops.md#2-сверить-настройки-cloud-run).

1. В **Actions → Deploy Cloud Run** выбери `main`, оставь `ci_run_id` пустым
   и запусти `settings-plan`. Проверь все изменения, включая переменные и масштабирование.
2. Если план ожидаемый, запусти `settings-apply`. Он заново строит и проверяет
   план с текущим состоянием и применяет его в том же запуске. При изменении
   main или настроек между запусками повтори проверку. Проверь /ready и админку.

После изменения масштабирования проверь [предпросмотр XLSX](deployment.md#обмен-xlsx)
и [загрузку фотографий](deployment.md#загрузка-фотографий-в-cloud-run) после простоя.

Workflow берёт `service_images` из GCS state и передаёт последним файлом переменных.
Разрешены только обновления существующих сервисов на месте. Изменение настроек
может создать ревизию с тем же образом. При недоступном state, расхождении
образов с шаблоном Cloud Run или замене ресурса применение блокируется.
Сверь backend, последние успешные релизы и ревизии с трафиком. Если старый
образ уже применён, восстанови нужную версию обычным выпуском из проверенного CI.
Проверка настроек сохраняет текущую версию, даже если она ошибочная.

Для ручных операций с другими ресурсами из каталога Terraform перед каждым
планом получи свежую карту образов. Прекрати работу при ошибке команды или
при неожиданном изменении образа в плане. Применяй только проверенный файл плана.

```bash
set -o pipefail
terraform output -json service_images |
  jq -e 'select(type == "object" and length > 0) | {images: .}' > current-images.tfvars.json
```

### Один раз подключить GitHub к GCP

Действия выполняет владелец проекта в Cloud Shell. В GitHub создай Environment
`production` и ограничь выкладки веткой `main`. Если в репозитории доступны
required reviewers, добавь их для подтверждения запуска.

В GCP создай отдельную учётку деплоя и Workload Identity Federation. Для настроек
ниже нужны числовые ID репозитория и его владельца. Их можно получить через
`gh api repos/dr-aw/tireshop --jq '[.id, .owner.id] | @tsv'`.

```bash
project=tireshop-513806
repo=dr-aw/tireshop
repo_id='ЧИСЛОВОЙ_ID_РЕПОЗИТОРИЯ'
owner_id='ЧИСЛОВОЙ_ID_ВЛАДЕЛЬЦА'
pool=github-deploy
provider=tireshop
deploy_sa="tireshop-deploy@$project.iam.gserviceaccount.com"
project_number=$(gcloud projects describe "$project" --format='value(projectNumber)')

gcloud services enable iamcredentials.googleapis.com sts.googleapis.com --project="$project"
gcloud iam service-accounts create tireshop-deploy --project="$project"
gcloud iam workload-identity-pools create "$pool" --project="$project" --location=global
gcloud iam workload-identity-pools providers create-oidc "$provider" \
  --project="$project" --location=global --workload-identity-pool="$pool" \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
  --attribute-condition="assertion.repository_id=='$repo_id' && assertion.repository_owner_id=='$owner_id' && assertion.ref=='refs/heads/main' && assertion.workflow_ref=='$repo/.github/workflows/deploy-cloud-run.yml@refs/heads/main' && assertion.environment=='production'"
gcloud iam service-accounts add-iam-policy-binding "$deploy_sa" --project="$project" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$project_number/locations/global/workloadIdentityPools/$pool/attribute.repository_id/$repo_id"
gcloud iam workload-identity-pools providers describe "$provider" \
  --project="$project" --location=global --workload-identity-pool="$pool" --format='value(name)'
```

Дай `tireshop-deploy` следующие права для выкладки и чтения текущего Terraform
окружения:

| Где | Права |
| --- | --- |
| Приватный бакет Terraform state | `roles/storage.objectAdmin` для state и блокировки |
| Artifact Registry `tireshop` в `asia-southeast1` | `roles/artifactregistry.writer` |
| Три сервиса Cloud Run в `europe-west4` | `roles/run.developer` |
| Runtime-аккаунты `tireshop-catalog`, `tireshop-requests` и `tireshop-exchange` | `roles/iam.serviceAccountUser` для `iam.serviceAccounts.get` при refresh и `iam.serviceAccounts.actAs` при deploy |
| Проект GCP | `roles/serviceusage.serviceUsageViewer` для списка API и `roles/browser` для чтения метаданных проекта |
| Проект GCP, Secret Manager | Custom role для чтения метаданных и IAM текущих и будущих секретов |
| Бакет фотографий, если он есть в state | Custom role с `storage.buckets.get` и `storage.buckets.getIamPolicy` на этом бакете |

Перед чтением списка API провайдер Google вызывает Cloud Resource Manager
`projects.get`. Если в логе `google_project_service` возвращает 403 при
наличии Service Usage Viewer, проверь право `resourcemanager.projects.get`
у учётки деплоя. [Права роли Browser](https://docs.cloud.google.com/iam/docs/roles-permissions/browser).

Выдать эти права на конкретные ресурсы можно из Cloud Shell. Подставь в
`state_bucket` имя своего бакета Terraform state:

```bash
state_bucket='ИМЯ_БАКЕТА_STATE'
member="serviceAccount:$deploy_sa"

for role in roles/serviceusage.serviceUsageViewer roles/browser; do
  gcloud projects add-iam-policy-binding "$project" \
    --member="$member" --role="$role" --condition=None
done
gcloud storage buckets add-iam-policy-binding "gs://$state_bucket" \
  --member="$member" --role=roles/storage.objectAdmin --condition=None
gcloud artifacts repositories add-iam-policy-binding tireshop \
  --project="$project" --location=asia-southeast1 \
  --member="$member" --role=roles/artifactregistry.writer --condition=None
for service in catalog requests exchange; do
  gcloud iam service-accounts add-iam-policy-binding "tireshop-$service@$project.iam.gserviceaccount.com" \
    --project="$project" --member="$member" --role=roles/iam.serviceAccountUser --condition=None
  gcloud run services add-iam-policy-binding "tireshop-$service" \
    --project="$project" --region=europe-west4 \
    --member="$member" --role=roles/run.developer --condition=None
done
```

#### Права Secret Manager для Terraform refresh

Terraform читает метаданные секретов и их IAM-политики при построении плана.
Выдайте аккаунту из `GCP_DEPLOY_SERVICE_ACCOUNT` одну роль на уровне проекта,
чтобы она действовала и для новых секретов, включая `tireshop-storefront-dispatch`.
Роль содержит два права чтения. Доступ приложения к значениям секретов
выдаётся отдельно его runtime-аккаунту.
[Разрешения Secret Manager](https://docs.cloud.google.com/iam/docs/roles-permissions/secretmanager).

Для уже настроенного деплоя выполните этот блок отдельно в Cloud Shell от
имени администратора проекта. В `deploy_sa` укажите аккаунт из
`GCP_DEPLOY_SERVICE_ACCOUNT`.

```bash
project='tireshop-513806'
deploy_sa="tireshop-deploy@$project.iam.gserviceaccount.com"
role_id='tireshopSecretMetadataReader'
if ! gcloud iam roles describe "$role_id" --project="$project" >/dev/null; then
  gcloud iam roles create "$role_id" --project="$project" \
    --title='Tireshop Terraform secret metadata reader' \
    --permissions=secretmanager.secrets.get,secretmanager.secrets.getIamPolicy
fi
gcloud projects add-iam-policy-binding "$project" \
  --member="serviceAccount:$deploy_sa" --role="projects/$project/roles/$role_id" --condition=None
```

Если refresh падает с `secretmanager.secrets.getIamPolicy`, после выдачи роли
повторите workflow в режиме `plan`. При повторном 403 проверьте, что секрет
существует в указанном проекте и роль выдана аккаунту из workflow. Если
Terraform построил план и показал изменения инфраструктуры, сверьте
production state и актуальные настройки Cloud Run перед выпуском образов.

Если Terraform управляет бакетом фотографий, создай роль для чтения его
метаданных и IAM. Если эта роль уже создана, достаточно привязки:

```bash
if ! gcloud iam roles describe tireshopMediaMetadataReader --project="$project" >/dev/null 2>&1; then
  gcloud iam roles create tireshopMediaMetadataReader --project="$project" \
    --title='Tireshop media metadata reader' \
    --permissions=storage.buckets.get,storage.buckets.getIamPolicy
fi
gcloud storage buckets add-iam-policy-binding "gs://$project-product-media" \
  --member="$member" --role="projects/$project/roles/tireshopMediaMetadataReader" --condition=None
```

Добавь в **Settings → Environments → production → Environment variables**:

| Переменная | Значение |
| --- | --- |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Полное имя провайдера из команды `describe` |
| `GCP_DEPLOY_SERVICE_ACCOUNT` | `tireshop-deploy@tireshop-513806.iam.gserviceaccount.com` |
| `GCP_TF_STATE_BUCKET` | Имя существующего бакета state без `gs://` |

Workflow сам подставляет `images` из state и выбранного релиза. Остальные
переменные должны совпадать с рабочим окружением. Для приватных GHCR packages
разреши репозиторию читать все три пакета через Actions.

### Первый запуск из GitHub

1. После попадания workflow в `main` запусти **Actions → CI** на `main`, если
   у подходящего успешного запуска нет `api-release-<run_id>-<run_attempt>`.
   Возьми тег из GitHub Releases или `run_id` из URL этого запуска.
   По тегу выбирается закреплённая попытка CI, по ID — последняя.
2. В **Actions → Deploy Cloud Run → Run workflow** выбери `main`, укажи
   в `ci_run_id` выбранный тег или ID и оставь режим `plan`. С текущими образами Terraform должен
   показать чистый план. С новыми образами допустимо обновление существующих
   европейских API. Исправь прочие расхождения до выпуска.
3. Проверь совместимость схем с текущими и выбранными образами. Миграции
   применяются отдельно. Повтори запуск с тем же `ci_run_id` и режимом
   `apply`. Workflow заново строит и проверяет план перед применением.
4. После успешных `/ready` проверь каталог и админку через Yandex Gateway,
   а при изменении статики опубликуй витрину. Для отката возьми предыдущие
   digest из summary и примени их вручную после проверки совместимости со схемой.

[Федерация для GitHub Actions](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) ·
[Terraform backend GCS](https://developer.hashicorp.com/terraform/language/backend/gcs) ·
[GitHub Environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).

## Подготовка пустой Aiven: ручная процедура

Для PostgreSQL 18 подготовлен [bootstrap.sql](../../deploy/aiven/bootstrap.sql).
Это административный SQL без паролей, не миграция таблиц. Запускать **один раз**
в выделенной пустой `defaultdb` под её владельцем с CREATEROLE, без superuser.
CREATEDB означает право создавать новые БД, а не права владельца существующей.
В DBeaver сначала проверить:

```sql
SELECT current_user, pg_get_userbyid(datdba) AS database_owner,
       has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_schema
FROM pg_database WHERE datname = current_database();
```

Затем открыть bootstrap.sql в редакторе, привязать именно к `defaultdb` и выполнить
**как скрипт целиком**. Он создаёт роли и схемы внутри транзакции, без таблиц и
паролей; при конфликте имён или ошибке всё откатывается. Если DBeaver оставил
транзакцию в aborted state, выполнить `ROLLBACK` и разобрать ошибку. Повторный
запуск после успеха намеренно отклоняется: bootstrap не является обновлением БД.
Он снимает CREATE/TEMP у PUBLIC в выделенной БД — для БД с другими приложениями
эта процедура без отдельного review не подходит.

`bootstrap.sql` создаёт схемы catalog и requests. Для обмена на пустой БД
владелец один раз создаёт отдельные роли и схему. Права на таблицы выдаст
миграция. В действующей БД сначала проверьте наличие этих объектов.

```sql
BEGIN;
CREATE ROLE defaultdb_exchange NOLOGIN NOINHERIT;
CREATE ROLE defaultdb_exchange_login LOGIN NOINHERIT;
GRANT defaultdb_exchange TO defaultdb_exchange_login WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;
GRANT CONNECT ON DATABASE defaultdb TO defaultdb_exchange_login;
CREATE SCHEMA exchange AUTHORIZATION defaultdb_migrator;
COMMIT;
```

Проверить результат (паролей запрос не возвращает):

```sql
SELECT rolname, rolcanlogin, rolcreaterole, rolcreatedb
FROM pg_roles
WHERE rolname IN ('defaultdb_catalog', 'defaultdb_requests', 'defaultdb_migrator',
                 'defaultdb_catalog_login', 'defaultdb_requests_login',
                 'defaultdb_migration_login', 'defaultdb_exchange', 'defaultdb_exchange_login')
ORDER BY rolname;

SELECT schema_name, schema_owner
FROM information_schema.schemata
WHERE schema_name IN ('catalog', 'requests', 'exchange');
```

Дальше в доверенной пользовательской admin-среде открыть psql как текущий
Aiven administrator, с `sslmode=verify-full` и CA. Пароль администратора вводить
в скрытый prompt (`-W`), не включать в URI. В интерактивном psql выполнить:

```text
\password defaultdb_catalog_login
\password defaultdb_requests_login
\password defaultdb_exchange_login
\password defaultdb_migration_login
```

Четыре разных случайных пароля сгенерировать в своём password manager. `\password`
не пишет пароль в историю и хеширует перед отправкой серверу. Runtime-пароли
впоследствии добавить в соответствующие GCP secrets. Для ручного запуска
сохранить пароль мигратора в admin-среде в файле с правами 600 вне Git.
Не использовать обычный ALTER ROLE ... PASSWORD с открытым паролем в DBeaver.

Скрипт [aiven-migrate.sh](../../scripts/aiven-migrate.sh) запускает владелец
либо [Cloud Run Job](migration-job.md). Цель фиксирована: этот Aiven host, порт 22201, defaultdb,
LOGIN `defaultdb_migration_login`. CA и пароль берутся из файлов. Пример путей
ниже заменить своими; никаких production файлов в dev/agent не монтировать:

```bash
export PGSSLROOTCERT=/absolute/private/path/ca.pem
export MIGRATION_PASSWORD_FILE=/absolute/private/path/migration-password
bash scripts/aiven-migrate.sh status
# После подготовки всех трёх схем и проверки production.json.
bash scripts/aiven-migrate.sh up-to
bash scripts/aiven-migrate.sh status
```

Порядок — catalog, requests, exchange. При первой ошибке выпуск останавливается.
Подробности провайдера в лог не попадают. Проверить историю можно из DBeaver:

```sql
SELECT version_id, is_applied FROM catalog.goose_db_version ORDER BY id;
SELECT version_id, is_applied FROM requests.goose_db_version ORDER BY id;
SELECT version_id, is_applied FROM exchange.goose_db_version ORDER BY id;
```

Это история применений, не просто максимальный номер версии. Миграции создают
пустой каталог, заявки и таблицы авторизации. Данные, фото и первый администратор
готовятся отдельно; до этого API нельзя считать готовыми к реальным заказам.

## Фотографии

[Бакет Google Storage](../../deploy/terraform/media.tf) остаётся источником
ранее опубликованных WebP. Он допускает публичное чтение и перечисление
объектов. Оригиналы и документы поставщиков в него не загружайте.

Для [галерей v4](static-storefront.md#галереи-yandex-cdn) используются
Yandex Object Storage и CDN. Сервис catalog получает доступ к загрузке
через `runtime.photo_uploads`. Проверьте [обработку](deployment.md#загрузка-фотографий-в-cloud-run)
и [удаление](deployment.md#удаление-фотографий-товаров) на тестовом товаре.

## Первый администратор магазина

Перед запуском примените миграции requests из выбранного выпуска.
Пароль магазина хранится только как Argon2id hash.
Утилита admin-user --production фиксирует Aiven/defaultdb, verify-full и LOGIN
мигратора, устанавливает роль defaultdb_migrator. Повторный запуск меняет пароль,
активирует аккаунт, сохраняет его роль и отзывает прежние сессии. Runtime прав создания
администраторов не получает.

Собрать в Linux dev container (без production credentials):

```bash
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 mise exec -- go build -o build/admin-user ./cmd/admin-user
```

Загрузить бинарник build/admin-user в свою доверенную admin-среду Cloud Shell.
Туда же предоставить CA, отдельный файл пароля defaultdb_migration_login и
отдельный файл нового пароля магазина. Файлы с паролями — вне Git, права 600;
пароль магазина должен содержать от 15 символов и занимать до 1024 байт. Не вводить пароли в аргументы команд или SQL.
Не загружать их в dev/agent container. Пример запуска в Cloud Shell:

```bash
chmod 700 ~/admin-user
chmod 600 ~/migration-password ~/shop-admin-password
export PGSSLROOTCERT="$HOME/ca.pem"
export MIGRATION_PASSWORD_FILE="$HOME/migration-password"
~/admin-user --production admin "$HOME/shop-admin-password"
```

Ожидается Account saved; previous sessions revoked. Ошибки подключения намеренно
не содержат DSN/паролей. Агент не выполняет эту команду на Aiven.

В catalog и exchange переменная `ADMIN_SESSION_URL` формируется из адреса
requests в [конфигурации сервисов](../../deploy/environments/services.json).
Открыть `/administrator` на домене шлюза, проверить список/сохранение товаров и выход.
Перезапуск/повторное создание аккаунта отзывает прежние сессии только при
повторном запуске admin-user, обычный restart API не сбрасывает SQL-сессии.
После успешного создания хранить пароль магазина в password manager, временную
копию файла удалить из Cloud Shell. Бинарник в production API image не включается.
