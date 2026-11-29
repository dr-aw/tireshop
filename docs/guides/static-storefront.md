# Сборка и публикация SSG

Витрина публикуется в Yandex Object Storage через API Gateway. Решение и ограничения —
[ADR 0007](../decisions/0007-static-storefront.md).

## Локально в Linux dev container

`mise run dev` сохраняет Vite/API workflow. Он не проверяет production HTML.
Для готового HTML:

```bash
mise run frontend:build
mise run test:ssg
mise exec -- bun frontend/scripts/preview.ts
```

Без настроек сборка использует только синтетический каталог из 30 товаров.
Preview доступен на 127.0.0.1:5175, при необходимости открыть через VS Code Ports.
Он возвращает настоящие 404; Vite SPA fallback для этой проверки не подходит.
Для локального API перед сборкой задать `SSG_CATALOG_URL` с адресом
`http://127.0.0.1:8081/api/products/snapshot`. Можно передать `SSG_SNAPSHOT_FILE`
с публичным JSON; этот файл не коммитить. Не задавать оба источника одновременно.
`SITE_ORIGIN` задаёт origin canonical/sitemap, по умолчанию локальный адрес.

Сборка сначала проверяет снимок, пишет `frontend/dist-next`, затем заменяет dist.
Ошибка сохраняет предыдущий dist. `publication.json` содержит версию снимка,
время и SHA кода; персональных данных там нет. Ответ API ограничен 32 MiB,
timeout 20 секунд. Если версия изменилась до завершения сборки, публикация
отменяется и нужна повторная попытка. Пустой каталог разрешается только явным
`SSG_ALLOW_EMPTY=true`, чтобы сбой экспорта не очистил магазин.

## Контент

«О нас»/«Контакты» — `frontend/src/information.tsx`, текст из бизнес-PDF.
Логотип используется из SVG заказчика; новые фотографии не добавлялись.
В «Контактах» подключены прямые ссылки MAX/WhatsApp/Telegram и локальные SVG;
адреса находятся в frontend/src/contact-messengers.tsx, источники значков —
[источники SVG](../decisions/contact-icon-sources.md).
Блог пока показывает подготовку материалов. XLSX содержит семь черновиков:
сравнения шин без конкретных ссылок на тесты, рекомендации по возрасту/износу,
маркировку и новости о пошлинах/моделях. Они требуют редакционной проверки;
фиктивные даты и просмотры из макета не перенесены. Редактор/CMS не добавлялись.

## Публикация в Yandex

1. В GitHub Actions задайте переменные репозитория: `SSG_CATALOG_URL` — HTTPS URL
   публичного снимка, `SITE_ORIGIN` — HTTPS origin витрины, `YANDEX_STATIC_BUCKET` —
   имя приватного бакета.
2. Сохраните ключи записи в бакет в Actions secrets
   `YANDEX_STATIC_ACCESS_KEY_ID` и `YANDEX_STATIC_SECRET_ACCESS_KEY`.
3. Запустите [workflow публикации](../../.github/workflows/yandex-static.yml)
   вручную. Он загружает ресурсы из `frontend/dist` перед HTML.
4. Через API Gateway проверьте каталог, прямой вход на карточку, фото, админку
   и отправку заявки. Для отсутствующего товара проверьте HTTP 404.
5. Для публикации при push в main задайте `YANDEX_STATIC_DEPLOY_ENABLED=true`.

## Прямые фотографии Google Storage

Чтобы браузер загружал фото напрямую, задайте в Actions переменную
`VITE_MEDIA_BASE_URL` с публичным HTTPS URL бакета фотографий без суффикса
`/media`. Пересоберите витрину и проверьте URL превью и оригинала. В БД
сохраняются относительные пути `/media/...`.
