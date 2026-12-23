# Учёт существующих ресурсов Yandex Cloud в Terraform

В [`deploy/yandex`](../../deploy/yandex/main.tf) API Gateway читается по ID.
В локальный state можно импортировать существующие бакеты Object Storage и,
после сверки, прямые IAM-привязки отдельных сервисных ролей на этих бакетах.
Желаемая [спецификация шлюза](gateway-revisions.md) собирается отдельно
из Git. Для [сверки шлюза с Git](gateway-revisions.md#сверить-шлюз-с-git)
запустите Check Yandex Gateway на main. Для этой проверки достаточно
сервисного аккаунта с правами чтения шлюза. Импорт бакетов и профиль YC
на компьютере не требуются.
Для [настройки доступа из GitHub](gateway-revisions.md#подключить-github-actions-один-раз)
есть [отдельная конфигурация](../../deploy/yandex/access/main.tf). Она
не управляет аккаунтом чтения витрины и его правами. Описанный ниже
импорт бакетов использует собственный state и свежую выгрузку из облака.

В провайдере `yandex-cloud/yandex` 0.268.0 ресурс `yandex_api_gateway` не поддерживает
import. Data source читает метаданные шлюза. Действующая OpenAPI отдельно
выгружается в локальный файл и проверяется на наличие версии OpenAPI 3 и карты
`paths`. Terraform не сравнивает файл с облаком и не отправляет его в Gateway.
[Код ресурса API Gateway в закреплённой версии](https://github.com/yandex-cloud/terraform-provider-yandex/blob/v0.268.0/yandex/services/serverless/apigateway/pluginsdk/resource_yandex_api_gateway.go).

При первом импорте Terraform берёт настройки бакетов из state. Настройки
доступа, включая публичность, ACL и политики, а также CORS, версионирование,
шифрование, lifecycle и содержимое бакетов сверяются отдельно. IAM-привязка в
`bucket_iam` задаёт полный список прямых участников **одной роли на одном
бакете**. По умолчанию этот список привязок пуст. Удаление объектов вместе с
бакетом отключено. Защита `prevent_destroy` действует, пока соответствующий
ресурс объявлен в конфигурации.

## Локальная проверка

Из корня репозитория в Linux dev container с инструментами из lock-файла:

```bash
mise exec -- terraform -chdir=deploy/yandex fmt -check -recursive
mise exec -- terraform -chdir=deploy/yandex init -backend=false -input=false -lockfile=readonly
mise exec -- terraform -chdir=deploy/yandex validate
mise exec -- terraform -chdir=deploy/yandex test -no-color
```

Тесты используют mock-провайдер и [синтетический OpenAPI](../../deploy/yandex/tests/gateway.example.yaml)
с задокументированными маршрутами и адресами `example.invalid`. Эти проверки
покрывают чтение заданного шлюза, привязки бакетов и ролей, проверку входного
файла и не требуют облачной авторизации. При обновлении версии провайдера
обновите lock в Linux для обеих целевых архитектур:

```bash
mise exec -- terraform -chdir=deploy/yandex providers lock \
  -platform=linux_amd64 -platform=linux_arm64
```

## Подготовка инвентаря владельцем

1. Используйте отдельную закрытую рабочую копию и профиль YC с доступом на
   чтение метаданных Gateway, конфигурации бакетов и их прямых IAM-привязок.
   Передайте Terraform короткоживущий IAM-токен через `YC_TOKEN`. Для этой
   процедуры не используйте ключи публикации витрины. Храните state, копии,
   планы, выгрузку OpenAPI и tfvars в закрытом рабочем пространстве вне Git.
   [Аутентификация провайдера](https://yandex.cloud/en/docs/terraform/authentication).
2. Сверьте ID и каталог Gateway и бакетов. Имя бакета витрины берите из
   `YANDEX_STATIC_BUCKET` и сверяйте с интеграциями Gateway. Учитывайте
   дополнительные бакеты медиа только после сверки с CDN и каталогом.
   Для каждого бакета в консоли проверьте публичность, ACL, bucket policy
   и вкладку «Права доступа». Отдельно проверьте права, унаследованные из
   каталога облака. Для витрины установите, какие существующие учётные записи
   читают HTML через Gateway и публикуют файлы через Actions.
   [Права на бакеты](https://yandex.cloud/en/docs/storage/operations/buckets/iam-access).
3. Сохраните метаданные и полный OpenAPI действующего шлюза. В командах
   `gateway_id` и `storefront_bucket` содержат значения из инвентаря.

   ```bash
   umask 077
   inventory_dir=$(mktemp -d)
   yc serverless api-gateway get --id "$gateway_id" --format yaml > "$inventory_dir/gateway.yaml"
   yc serverless api-gateway get-spec --id "$gateway_id" > "$inventory_dir/gateway.openapi.yaml"
   yc storage bucket get "$storefront_bucket" --full > "$inventory_dir/storefront.yaml"
   ```

   Сверьте точные пути и соответствующие префиксы для catalog, requests и
   exchange. Проверьте приоритет специальных префиксов над `/api/admin`, передачу
   исходного пути, запросов с сессией и параметры интеграций статики, включая
   `404.html` и прямые ссылки. Источник для импорта и сверки — полный экспорт.
   [Маршруты приложения](deployment.md#маршруты-api-gateway) ·
   [Экспорт шлюза](https://yandex.cloud/en/docs/cli/cli-ref/serverless/cli-ref/api-gateway/get-spec).

4. Создайте `$inventory_dir/import.tfvars`. Пример показывает форму данных.
   В `gateway_spec_path` укажите абсолютный путь к выгрузке. Начните с пустого
   `bucket_iam`. Добавляйте роль только после подтверждения полного списка
   её **прямых** участников.

   ```hcl
   gateway_id        = "existing-gateway-id"
   gateway_folder_id = "existing-gateway-folder-id"
   gateway_spec_path = "/path/to/private/gateway.openapi.yaml"
   buckets = {
     example-tireshop-storefront = "existing-bucket-folder-id"
   }

   bucket_iam = {}
   ```

## Импорт в локальный state

1. Запустите `init -backend=false -input=false -lockfile=readonly` для `deploy/yandex`
   и выполните команды ниже из этого каталога. Для первого запуска проверьте
   отсутствие state другого проекта. При повторном запуске сохраните закрытую
   резервную копию имеющегося state. Импорт обновляет только state.
2. Импортируйте каждый бакет по имени. Используйте одно имя для ключа в
   `buckets` и для ID импорта.

   ```bash
   terraform import -input=false -lock-timeout=60s -var-file="$inventory_dir/import.tfvars" \
     "yandex_storage_bucket.existing[\"$storefront_bucket\"]" "$storefront_bucket"
   ```

3. Если подтверждена отдельная IAM-роль непосредственно на бакете, добавьте
   запись формы `bucket_iam = { "имя-бакета" = { "storage.роль" = ["serviceAccount:ID"] } }`
   со всеми участниками роли. Если права выданы через каталог облака, ACL
   или bucket policy, пропустите этот шаг. Подставьте в `role` проверенную
   сервисную роль. Для версии 0.268.0 ID импорта имеет формат `имя-бакета,роль`.
   [Код разбора ID](https://github.com/yandex-cloud/terraform-provider-yandex/blob/v0.268.0/yandex/services/iam/framework/accessbinding/iam_binding.go#L211-L224).

   ```bash
   terraform import -input=false -lock-timeout=60s -var-file="$inventory_dir/import.tfvars" \
     "yandex_storage_bucket_iam_binding.existing[\"$storefront_bucket/$role\"]" \
     "$storefront_bucket,$role"
   ```

4. Выполните `terraform state list` и сверяйте каждый адрес перед повтором
   импорта. При прерывании продолжайте с первого отсутствующего адреса.
   Проверьте ID, каталоги и полный набор участников через `terraform state show`
   в закрытой сессии. После импорта выполните обычный план с refresh:

   ```bash
   terraform plan -input=false -lock-timeout=60s -detailed-exitcode \
     -var-file="$inventory_dir/import.tfvars"
   ```

   Критерий приёмки — код `0` и отсутствие действий над бакетами и IAM. При
   коде `1` разберите ошибку чтения или конфигурации. При коде `2` сверяйте
   пропущенные импорты, ID, роли и полный состав участников. Для этой процедуры
   достаточно импорта и плана. `terraform apply` не требуется.

## Что остаётся проверить

- Для реальной сверки нужны инвентарь владельца, актуальный экспорт шлюза,
  профиль чтения и доступ к метаданным Object Storage. Локальные mock-планы
  не подтверждают работу импорта с конкретной учётной записью.
- На согласованном окружении проверьте существующую витрину, карточку,
  статью, 404 и маршрутизацию всех трёх API. Публикация файлов остаётся
  в [отдельном workflow](static-storefront.md#публикация-в-yandex).
- Управление Gateway ожидает поддержку импорта провайдером и проверку
  сохранения доменов, сертификатов, сетевых настроек и OpenAPI. Удалённый
  backend, управление ACL и политиками,
  существующими аккаунтами витрины, ключами, CDN и DNS требуют отдельных решений.
