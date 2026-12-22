# Окружение разработчика

[Краткий запуск](../../README.md) · [Разработка](development.md)

## Запуск агентного окружения

Общие инструменты проекта задаются в `mise.toml`/`mise.lock`. Codex, Claude Code, T3 Code и Gemini CLI находятся
только в `mise.agent.toml`/`mise.agent.lock`: сервис agent задаёт `MISE_ENV=agent`
и устанавливает общий набор вместе с этим профилем. Dev и CI профиль agent
не включают. После изменения версий в `mise.agent.toml` обновите lock-файл
с профилем `agent`. Для этого подойдёт работающий dev-контейнер, даже если
agent не запускается. Например, для обновления Codex и T3 выполните на хосте:

```bash
docker compose exec -T dev mise -E agent lock codex 'npm:t3'
docker compose exec -T dev mise -E agent install --locked
docker compose -f compose.yaml -f compose.agent.yaml up -d --no-deps --force-recreate --wait agent
```

Добавьте в коммит `mise.agent.toml`, `mise.agent.lock` и изменения в
`.mise/locks/mise.agent/`, если mise сгенерировал файлы для npm-пакетов.
Agent читает эти файлы из смонтированного `/workspace` и выполняет
`mise install --locked` при старте. Если вместе с версиями менялись Dockerfile
или bootstrap, добавьте `--build` к команде `up`.

Команды Docker выполнять в терминале **macOS**, из корня проекта.
Runtime должен работать, активный Docker context — `lighter`.
Перед первым запуском создайте файл локального пароля по инструкции ниже.

```bash
docker compose -f compose.yaml -f compose.agent.yaml up -d --build agent
docker compose -f compose.yaml -f compose.agent.yaml logs -f agent
```

Первый запуск скачивает инструменты. Дождаться `bootstrap complete`; Ctrl+C
закрывает просмотр логов, а контейнер продолжает работать.

```bash
docker compose -f compose.yaml -f compose.agent.yaml ps
docker compose -f compose.yaml -f compose.agent.yaml exec agent bash
```

Внутри контейнера:

```bash
mise exec -- codex --version
mise exec -- codex login --device-auth
mise exec -- codex
```

Вход выполняется пользователем: открыть показанный URL в браузере Mac и ввести
код. Device login должен быть разрешён для аккаунта/организации. Если он
недоступен, подобрать поддерживаемый способ входа отдельно; токены не помещать
в проект. Проверка входа: `mise exec -- codex login status`.
Настройки хранения авторизации по умолчанию используют файл или доступное
системное хранилище; в этом Linux-образе keyring не настроен. При необходимости
явно использовать `codex -c 'cli_auth_credentials_store="file"' login --device-auth`.
См. [авторизацию Codex](https://learn.chatgpt.com/docs/auth).

Каждый запуск entrypoint доверяет конфигурации этого проекта, выполняет
`mise install --locked`, обновляет shims и проверяет CLI. Lockfile не обновляется.
После bootstrap контейнер запускает сервер T3 Code. Healthcheck проверяет HTTP
на loopback внутри agent. При сбое запуска проверить логи Compose.

### Отдельный Codex через прокси

На хосте положите базовый URL Responses API в `../tireshop-secrets/proxy_url`
и ключ в `../tireshop-secrets/proxy_api_key`. В URL указывайте базу API
(например, `https://proxy.example.com/v1`), без конечного `/responses`.
Пути можно переопределить переменными Compose `MY_CLI_LLM_PROXY_URL_PATH` и
`MY_CLI_LLM_PROXY_API_KEY_PATH`. Файлы должны быть доступны на чтение
пользователю контейнера.

При каждом старте bootstrap обновляет `/home/vscode/.codex_proxy/config.toml`
из двух Compose secrets. Конфиг содержит ключ, имеет права 600 и хранится
в отдельном томе. При смене URL или ключа обновите исходные файлы на хосте
и пересоздайте `agent`.

После первого добавления этой настройки или изменения bootstrap пересоберите
и пересоздайте `agent` на хосте.

```bash
docker compose -f compose.yaml -f compose.agent.yaml up -d --build --wait agent
```

В T3 откройте **Settings → Providers**, выберите окружение контейнера и
добавьте экземпляр через **Add provider → Codex → Configure manually**.
Задайте имя `Codex — Proxy` и **CODEX_HOME path** `/home/vscode/.codex_proxy`.
Оставьте **Shadow home path** и **Launch arguments** пустыми. Для подписки
ChatGPT используйте отдельный экземпляр Codex с обычным входом и каталогом
`/home/vscode/.codex`. Откройте новый тред, выберите прокси в селекторе модели
и отправьте проверочное сообщение.

### Подключение телефона и Gemini CLI

В оболочке agent выполнить `mise exec -- t3 connect link --headless` и пройти
авторизацию по выданной ссылке. Затем на хосте выполнить:

```bash
docker compose -f compose.yaml -f compose.agent.yaml restart agent
docker compose -f compose.yaml -f compose.agent.yaml exec agent mise exec -- t3 connect status
```

В приложении T3 Code для iOS или Android войти в тот же аккаунт T3 Connect,
выбрать окружение и открыть проект `/workspace`. Компьютер должен оставаться
включённым. Подключение использует исходящий туннель.
[Инструкция T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md).

Если телефон показывает `NOT REACHABLE`, проверьте туннель в оболочке agent.
Команда выводит только состояние привязки и результат внешней проверки.

```bash
mise exec -- t3 connect status --json |
  jq '{authenticated, linked, revoked, reachability: (.reachability | {status, cause})}'
```

Статус Docker `healthy` подтверждает только локальный HTTP. Сразу после запуска
при `connector_not_ready` подождите минуту и повторите проверку. Если вход и
привязка действуют, а при проверке появляется `no_connector`, Cloudflare
не видит активного туннеля. Проверьте исходящие соединения на порт 7844
по UDP (QUIC) и TCP (HTTP/2). Для сравнения можно подключить Mac к другой сети
и повторить проверку несколько раз. Ожидаемый результат — `reachable`.

После тайм-аутов QUIC версия T3 0.1.17 может запомнить переход на HTTP/2
на сутки в томе `agent_t3`. Перезапуск контейнера сохраняет этот выбор.
Для проверки сети не нужно удалять том или заново привязывать аккаунт.

В agent скрипт `.devcontainer/t3-agent.sh` раз в минуту проверяет доступность
T3 Connect при работающем туннеле. Если локальный HTTP отвечает, а две
проверки подряд для одного процесса вернули `no_connector` или
`origin_unreachable`, скрипт завершает только этот экземпляр `cloudflared`.
T3 запускает его заново. До следующей проверки проходит четыре минуты.
Если сама проверка не получила ответ, скрипт сбрасывает счётчик ошибок.
При `not_linked` с действующей привязкой дайте T3 время повторить регистрацию
после восстановления связи с `relay.t3.codes`.

Для отдельной сессии Gemini в оболочке agent выполнить `mise exec -- gemini`
и выбрать способ входа для своего аккаунта.

Для Claude Code 2.1.336 в оболочке agent выполнить `mise exec -- claude`
и пройти вход своим аккаунтом. Проверить версию: `mise exec -- claude --version`.
Автообновление отключено через `DISABLE_AUTOUPDATER=1`: версия меняется
в agent-профиле mise вместе с lock-файлом. `CLAUDE_CONFIG_DIR` указывает
на `/home/vscode/.claude` в отдельном томе с правами 700; состояние CLI
сохраняется при пересоздании контейнера. Авторизация выполняется отдельно
от Codex и Gemini. [Настройки Claude Code](https://code.claude.com/docs/en/settings).
В mise для этого пакета разрешён `postinstall` через `allow_builds`:
он устанавливает нативный бинарник из зафиксированной платформенной зависимости.

Для импорта локальных чатов Codex откройте в браузере на Mac
`http://127.0.0.1:13773/pair`. Чтобы скопировать только одноразовый код,
выполните на Mac из корня проекта:

```bash
docker compose -f compose.yaml -f compose.agent.yaml exec -T agent sh -c \
  'mise exec -- t3 auth pairing create --ttl 5m --json | jq -ej .credential' | pbcopy
```

Вставьте код в поле **Pairing token** и нажмите **Continue**. В версии
0.1.13 откройте **Settings → About → Welcome page → Open → Review all**,
выберите `/workspace` и нажмите **Start**. На телефоне откройте тот же проект.

## Git: hooks и авторство

При создании dev container через VS Code `postCreateCommand` запускает
`.devcontainer/setup-dev.sh`: установку `mise install --locked`, обновление
shims и настройку Git hooks. У dev нет отдельного volume для toolchain;
после пересоздания инструменты устанавливаются заново. Обычный restart
сохраняет установленные файлы. При запуске dev только через Compose или для
восстановления текущего контейнера выполнить внутри него:

```bash
bash .devcontainer/setup-dev.sh
```

После установки перезагрузить окно VS Code командой `Developer: Reload Window`,
если расширение Go было запущено до появления инструментов. PATH образа уже
содержит mise shims; добавлять пути с конкретными версиями Go не требуется.

Проект использует `.githooks/pre-commit` и `.pre-commit-config.yaml`.
Hadolint отключён для этого проекта; глобальная конфигурация хоста не меняется.
Проверяются размеры файлов, YAML/JSON5, маркеры конфликтов, окончания строк,
пробелы, Markdown и секреты. Отдельный hook ищет точное значение текущего
локального пароля БД в staged diff, включая удалённые строки; совпадения
не выводятся. Без читаемого secret-файла проверка блокирует коммит.
Gitleaks дополнительно ищет известные форматы секретов. Эти проверки не ловят
все преобразования/кодировки, старые пароли и могут быть обойдены через
`--no-verify`; они защищают от случайного коммита, а не от действий процесса.
Markdown проверяется без автоформатирования.
Ограничение Markdown-строк в 80 символов отключено в `.rumdl.toml`;
остальные правила остаются включены.
Версии CLI закреплены в `mise.toml`/`mise.lock`.

Для новой рабочей копии выполнить **на хосте** до запуска agent:

```bash
git config --local user.name "$(git config user.name)"
git config --local user.email "$(git config user.email)"
git config --local core.hooksPath .githooks
```

Первые две команды копируют ваше текущее Git-авторство в `.git/config`.
Если имя/email ещё не настроены, укажите их явно. Этот файл не коммитится,
но доступен контейнеру вместе с рабочей копией. Bootstrap agent и создание
Dev Container также подключают `.githooks`. Запускать `prek install` не нужно.

Обычный `git commit` на Mac вызывает проверки в уже запущенном сервисе `agent`
через Compose; внутри dev/agent проверки выполняются напрямую через mise.
Если agent остановлен или инструмент отсутствует, коммит прерывается.
На Mac используйте `git add` и обычный `git commit`; коммиты с временным индексом
(например, `git commit --only`) выполняйте внутри контейнера.

Установка инструментов и ручная проверка из терминала контейнера:

```bash
mise install --locked
mise run hooks
git var GIT_AUTHOR_IDENT
git var GIT_COMMITTER_IDENT
```

Первая проверка скачивает окружения hooks; требуется сеть. `mise run hooks`
проверяет tracked-файлы, а gitleaks — staged-изменения. Hook при коммите проверяет
staged-содержимое. Если исправлены пробелы или окончания строк, просмотрите diff
и снова добавьте исправления через `git add`. Новые файлы сначала добавьте в Git.
Проверки Go-кода запускаются отдельно задачами test/lint/build, описанными выше.

Агент создаёт только локальные коммиты от вашего имени. Push выполняете вы;
SSH-ключи и токен GitHub контейнеру для авторства не требуются.
Для [статистики GitHub](https://docs.github.com/en/account-and-profile/how-tos/contribution-settings/troubleshooting-missing-contributions)
email автора должен быть привязан к вашему аккаунту (можно использовать ваш
GitHub noreply), а коммиты должны попасть в default branch или `gh-pages`.

## Что сохраняется

| Данные | Место |
|---|---|
| Код | Bind mount проекта `/workspace` |
| XLSX/HTML/фото | `/workspace/.local`, read-only в agent |
| Установленные инструменты mise | Volume `agent_tools` → `/home/vscode/.local/share/mise` |
| Настройки, сессии и файловая авторизация Codex | Volume `agent_codex` → `/home/vscode/.codex`, права 700 |
| Конфиг и сессии Codex через прокси | Volume `agent_codex_proxy` → `/home/vscode/.codex_proxy`, права 700 |
| Состояние T3 Code, история и привязка T3 Connect | Volume `agent_t3` → `/home/vscode/.t3`, права 700 |
| Настройки, история и файловая авторизация Gemini | Volume `agent_gemini` → `/home/vscode/.gemini`, права 700 |
| Настройки, история и файловая авторизация Claude Code | Volume `agent_claude` → `/home/vscode/.claude`, права 700 |
| Настройки Tokscale и `device.json` | Volume `agent_tokscale` → `/home/vscode/.config/tokscale`, права 700 |
| PostgreSQL | Существующий volume `postgres_data` |
| Локальный пароль БД | Файл вне проекта `../tireshop-secrets/postgres_password` |

Compose добавляет к именам volumes имя проекта (обычно `tireshop_`).
Путь home с Mac не монтируется. Старые настройки/авторизация из `dev` не
копируются: первый вход в agent выполняется отдельно. Процессы пользователя
vscode внутри agent имеют доступ к его состоянию CLI, включая credentials.

Если Tokscale уже отправлял данные из контейнера без `agent_tokscale`,
соберите образ и перенесите `device.json` до первого пересоздания agent.
Так Tokscale продолжит обновлять существующее устройство.

```bash
docker compose -f compose.yaml -f compose.agent.yaml build agent
docker compose -f compose.yaml -f compose.agent.yaml exec -T agent \
  cat /home/vscode/.config/tokscale/device.json \
  | docker compose -f compose.yaml -f compose.agent.yaml run --rm --no-deps -T \
    --entrypoint sh agent -ec '
      device_json=$(jq -es "select(length == 1) | .[0] | select(.id | strings | length > 0)")
      umask 077
      set -C
      printf "%s\n" "$device_json" > "$TOKSCALE_CONFIG_DIR/device.json"
    '
```

Для нового agent Tokscale создаст `device.json` при первой отправке. Уберите
`TOKSCALE_DEVICE_ID` из команды отправки, чтобы Tokscale читал ID из тома.

Обычный restart и пересоздание agent сохраняют volumes:

```bash
docker compose -f compose.yaml -f compose.agent.yaml up -d --force-recreate --no-deps agent
```

Не использовать `down -v` для обычной остановки: он удаляет volumes проекта,
включая состояние CLI и данные PostgreSQL. Остановить только агента:

```bash
docker compose -f compose.yaml -f compose.agent.yaml stop agent
```

Выйти из аккаунта: внутри agent выполнить `mise exec -- codex logout`.
Это не удаляет историю сессий. Volumes не являются резервной копией: удаление
данных runtime/VM может их уничтожить.

## Работа с VS Code и ограничения

Dev Container использует `compose.dev-ca.yaml`: внешний CA Aiven монтируется
read-only из `../tireshop-secrets/ca.pem` в `/etc/tireshop-ca/ca.pem` только у dev.
Путь на хосте можно изменить через `AIVEN_CA_PATH` в `.env`; файл должен существовать.
CA не добавляется в image или системное хранилище доверия. Базовый Compose
и agent этого mount не содержат. После изменения выполнить в VS Code
`Dev Containers: Rebuild Container`.

Для ручного подключения из терминала dev используйте параметры отдельной команды:

```bash
psql "host=<Aiven-host> port=<Aiven-port> dbname=<database> user=<user> sslmode=verify-full sslrootcert=/etc/tireshop-ca/ca.pem" -W
```

Это инструкция для пользователя; агент не подключается к удалённой БД.
Глобальные PGHOST/PGDATABASE и настройки локальных задач не меняются.

Текущий `Reopen in Container` по-прежнему открывает человеческий сервис `dev`.
Agent запускается приведёнными командами с Mac; код виден в открытом редакторе.
Отдельная конфигурация VS Code для agent и проверка credential forwarding
ещё не настроены. Не запускать двух писателей одновременно в общей рабочей копии.

Agent работает без root, с cap_drop ALL/no-new-privileges, ограничениями CPU,
RAM и процессов, без sudo-разрешения vscode и без Docker/SSH socket mounts.
Сеть пока не ограничена allowlist. Настройки sandbox Codex не отключены;
полный запрос к модели и совместимость её sandbox проверяются после login.
Это не завершённая настройка для неограниченной автономной работы.

`.local` исключена из Git. `.dockerignore` по решению пользователя сохранён:
это не влияет на read-only mount исходников. Производные данные сохранять
в другом каталоге, например `artifacts/`; приватные отчёты не добавлять в Git.

Порядок обновления инструментов описан в разделе
[«Запуск агентного окружения»](#запуск-агентного-окружения).

## Проверка сохранности локальной PostgreSQL

В контейнере выполнить:

```bash
bash scripts/check-db-persistence.sh prepare
```

Скрипт создаёт отдельную техническую БД `tireshop_envcheck` и синтетическую
контрольную запись. Он использует локальный сервис `postgres:5432` и параметры
разработки из Compose; пароль читается из `PGPASSWORD_FILE`, переданного Compose.
Маркер и время запуска сервера сохраняются в игнорируемой `.tmp/`.
Не удалять этот файл между подготовкой и проверкой.

В терминале Mac из корня проекта:

```bash
docker compose -f compose.yaml -f compose.agent.yaml restart postgres
```

После готовности PostgreSQL, снова в контейнере:

```bash
bash scripts/check-db-persistence.sh verify
```

Успех требует и изменения времени запуска сервера, и наличия ранее записанного
маркера. Без перезапуска скрипт завершится с ошибкой. Техническая БД остаётся
для повторной проверки; данные приложения скрипт не изменяет. Эта проверка
подтверждает обычный restart, но не заменяет проверку восстановления из backup.

## Локальные секреты

Пароль хранится вне рабочей копии и build context. Первичная настройка файла
на Mac из корня проекта (команда не перезаписывает существующий файл):

```bash
mkdir -p ../tireshop-secrets
chmod 700 ../tireshop-secrets
(umask 077; set -C; openssl rand -hex 32 > ../tireshop-secrets/postgres_password)
```

`openssl` здесь только создаёт локальный файл; проектные инструменты работают
в Linux. Файл нельзя добавлять в Git или выводить в терминал. Для другого пути
скопируйте `.env.example` в `.env` и задайте `POSTGRES_PASSWORD_PATH`: это путь
на хосте, а не пароль. `.env` игнорируется Git и Docker; `.secrets/` тоже
исключена на случай ошибочного хранения внутри проекта.

Compose монтирует файл read-only в `/run/secrets/postgres_password` у
`postgres`, `dev` и `agent` (agent наследует доступ от dev). PostgreSQL использует
`POSTGRES_PASSWORD_FILE`, наши скрипты — `PGPASSWORD_FILE`. Это переменные
с путём; libpq/обычный `psql` самостоятельно `PGPASSWORD_FILE` не понимает.
Скрипт persistence читает файл и задаёт `PGPASSWORD` только своему процессу
и дочерним клиентам БД. В конфигурации environment контейнеров пароля нет.
Compose secrets — локальные файлы, не зашифрованное хранилище.

Применить конфигурацию с Mac, сохранив volumes:

```bash
docker compose -f compose.yaml -f compose.agent.yaml up -d postgres
docker compose -f compose.yaml -f compose.agent.yaml exec -T --user postgres postgres bash -s < scripts/apply-db-password.sh
docker compose -f compose.yaml -f compose.agent.yaml up -d dev agent
```

Первая команда пересоздаёт контейнер БД с secret mount. Для уже созданной БД
`POSTGRES_PASSWORD_FILE` не меняет пароль роли: вторая команда применяет его
через локальный Unix socket, без значения в аргументах и без вывода пароля.
Она предназначена только для нашей локальной БД. Данные и volume сохраняются.
Подключения с прежним паролем перестанут работать; открытое окно VS Code может
потребовать повторного подключения к dev после пересоздания контейнера.
Для смены пароля запишите новое случайное значение в файл и повторите команды;
если файл заменён целиком, используйте `--force-recreate` у обеих команд `up`,
чтобы bind mounts получили новый файл. Не используйте `down -v`.

Агент получает только локальный пароль для синтетических данных. Он может
прочитать его из secret mount и технически отправить через доступную сеть.
Правила AGENTS.md и hooks уменьшают риск ошибки, но не дают гарантии изоляции.
Production-секреты не передаются в dev/agent, AI-сессии и эту Compose-конфигурацию;
в будущем их передаёт отдельно управляемая среда production только runtime-сервисам.
Для строгого запрета отправки локальных данных потребуется отдельное ограничение
исходящей сети; сейчас оно не настроено.

См. [Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/)
и [настройки образа PostgreSQL](https://hub.docker.com/_/postgres).
