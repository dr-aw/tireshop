import { appendFileSync } from "node:fs";
import { checkLive, gatewayId } from "./gateway-check.mjs";
import { projectGateway } from "./gateway.mjs";

const issuer = "https://token.actions.githubusercontent.com";
const repository = "dr-aw/tireshop";
const audience = "https://github.com/" + repository;
const ref = "refs/heads/main";
const api =
  "https://serverless-apigateway.api.cloud.yandex.net/apigateways/v1/apigateways/";

async function request(send, url, options) {
  const response = await send(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error("Request failed");
  return response.json();
}

// Inspect the claims for setup and early mistakes only. Yandex verifies the JWT.
async function identity(env, send) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  if (
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".actions.githubusercontent.com") ||
    !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
  )
    throw Error("GitHub OIDC unavailable");
  url.searchParams.set("audience", audience);
  const { value } = await request(send, url, {
    headers: { Authorization: "Bearer " + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
  });
  const claims = JSON.parse(
    Buffer.from(value.split(".")[1], "base64url").toString(),
  );
  const subjects = [
    `repo:${repository}:ref:${ref}`,
    `repo:dr-aw@170372128/tireshop@1425488627:ref:${ref}`,
  ];
  if (
    claims.iss !== issuer ||
    claims.aud !== audience ||
    claims.repository !== repository ||
    claims.repository_id !== "1425488627" ||
    claims.repository_owner_id !== "170372128" ||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? "") ||
    claims.sha !== env.GITHUB_SHA ||
    claims.workflow_sha !== env.GITHUB_SHA ||
    claims.ref !== ref ||
    claims.event_name !== "workflow_dispatch" ||
    claims.workflow_ref !==
      `${repository}/.github/workflows/yandex-gateway.yml@${ref}` ||
    !subjects.includes(claims.sub)
  )
    throw Error("Unexpected GitHub identity");
  return { token: value, subject: claims.sub };
}

function setup(subject, gateway, sha) {
  return [
    "### Доступ к Gateway через Terraform",
    "",
    `Сверьте шлюз \`${gateway}\` и Subject \`${subject}\`.`,
    "Выполните блок в [Yandex Cloud Shell](https://console.yandex.cloud/). Для первого запуска ожидаются четыре добавления без изменений и удалений.",
    "",
    "```bash",
    "(",
    "  set -eu",
    "  umask 077",
    "  src=$(mktemp -d)",
    "  trap 'rm -rf \"$src\"' EXIT",
    '  cd "$src"',
    "  git init -q",
    `  git remote add origin https://github.com/${repository}.git`,
    `  git fetch --quiet --depth=1 --filter=blob:none origin ${sha}`,
    `  git checkout -q ${sha} -- .devcontainer/Dockerfile mise.toml mise.lock deploy/environments/services.json deploy/yandex/access`,
    `  bash deploy/yandex/access/cloud-shell.sh '${subject}'`,
    ")",
    "```",
    "",
    "Сохраните recovery_ids отдельно. Добавьте YC_GATEWAY_CHECKER_ID в Variables репозитория, затем запустите drift на main.",
  ].join("\n");
}

function usesIntegrationAccount(yaml, checker) {
  const { paths } = Bun.YAML.parse(yaml);
  return Object.values(paths).some((path) =>
    Object.values(path).some(
      (op) =>
        op?.["x-yc-apigateway-integration"]?.service_account_id === checker,
    ),
  );
}

export async function run(gateway, env, send = fetch) {
  const checker = env.YC_GATEWAY_CHECKER_ID;
  const id = gatewayId(gateway.urls);
  if (!id) return "ERROR: check gateway_default in services.json";
  if (!["setup", "drift"].includes(env.MODE))
    return "ERROR: expected setup or drift";
  if (env.MODE === "drift") {
    if (!/^[a-z0-9]{20}$/.test(checker ?? ""))
      return "ERROR: set YC_GATEWAY_CHECKER_ID from Terraform output checker_id";
    if (usesIntegrationAccount(gateway.yaml, checker))
      return "ERROR: YC_GATEWAY_CHECKER_ID belongs to a Gateway integration";
  }
  let stage = "check GitHub OIDC, main and the repository subject format";
  try {
    const { token, subject } = await identity(env, send);
    if (env.MODE === "setup") return setup(subject, id, env.GITHUB_SHA);

    stage =
      "check the Yandex federation, subject binding and YC_GATEWAY_CHECKER_ID";
    const { access_token } = await request(
      send,
      "https://auth.yandex.cloud/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
          audience: checker,
          subject_token: token,
          subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
        }),
      },
    );
    if (typeof access_token !== "string" || !access_token)
      throw Error("No IAM token");

    return await checkLive(gateway, async (operation, target) => {
      const url = api + target + (operation === "get" ? "" : ":spec");
      const data = await request(send, url, {
        headers: { Authorization: "Bearer " + access_token },
      });
      if (operation === "get") return data;
      if (data.apiGatewayId !== target) throw Error("Unexpected Gateway");
      return data.openapiSpec;
    });
  } catch {
    // Responses and exception messages can contain tokens or cloud configuration.
    return "ERROR: " + stage;
  }
}

if (import.meta.main) {
  const report = await run(projectGateway(), process.env);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
  if (/^(ERROR|DRIFT):/.test(report)) {
    console.error(report);
    process.exitCode = 1;
  }
}
