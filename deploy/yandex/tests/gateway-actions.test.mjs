import { expect, test } from "bun:test";
import { run } from "../gateway-actions.mjs";

const gatewayID = "g".repeat(20);
const checker = "c".repeat(20);
const storefront = "s".repeat(20);
const domain = gatewayID + ".example.apigw.yandexcloud.net";
const gateway = {
  urls: {
    gateway_default: "https://" + domain,
    gateway: "https://shop.invalid",
  },
  yaml: `openapi: 3.0.0
paths:
  /:
    get:
      x-yc-apigateway-integration:
        type: object_storage
        service_account_id: ${storefront}
`,
};
const env = {
  MODE: "drift",
  GITHUB_SHA: "a".repeat(40),
  YC_GATEWAY_CHECKER_ID: checker,
  ACTIONS_ID_TOKEN_REQUEST_URL:
    "https://test.actions.githubusercontent.com/id?api-version=2",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "private-request",
};
const claims = {
  sha: env.GITHUB_SHA,
  workflow_sha: env.GITHUB_SHA,
  sub: "repo:dr-aw/tireshop:ref:refs/heads/main",
  aud: "https://github.com/dr-aw/tireshop",
  iss: "https://token.actions.githubusercontent.com",
  repository: "dr-aw/tireshop",
  repository_id: "1425488627",
  repository_owner_id: "170372128",
  workflow_ref:
    "dr-aw/tireshop/.github/workflows/yandex-gateway.yml@refs/heads/main",
  ref: "refs/heads/main",
  event_name: "workflow_dispatch",
};

async function simulate({ inputs, identity, responses } = {}) {
  const payload = Buffer.from(
    JSON.stringify({ ...claims, ...identity }),
  ).toString("base64url");
  const value = "private-header." + payload + ".private-signature";
  const sequence = [
    { value },
    { access_token: "private-iam" },
    {
      id: gatewayID,
      domain,
      status: "ACTIVE",
      attachedDomains: [{ enabled: true, domain: "shop.invalid" }],
    },
    { apiGatewayId: gatewayID, openapiSpec: gateway.yaml },
  ];
  const calls = [];
  const result = await run(
    gateway,
    { ...env, ...inputs },
    async (url, options) => {
      const n = calls.length;
      calls.push(new Request(url, options));
      const data = responses?.[n] ?? sequence[n];
      if (data instanceof Error) throw data;
      return data instanceof Response ? data : Response.json(data);
    },
  );
  expect(result).not.toContain("private");
  expect(result).not.toContain(payload);
  expect(calls.every((call) => call.redirect === "error")).toBe(true);
  return { result, calls, value };
}

test("setup uses the actual main subject, never contacts Yandex or prints a token", async () => {
  for (const sub of [
    claims.sub,
    "repo:dr-aw@170372128/tireshop@1425488627:ref:refs/heads/main",
  ]) {
    const { result, calls } = await simulate({
      inputs: { MODE: "setup", YC_GATEWAY_CHECKER_ID: "" },
      identity: { sub },
    });
    expect(calls).toHaveLength(1);
    expect(result).toContain(sub);
    expect(result).toContain(`git checkout -q ${env.GITHUB_SHA}`);
    expect(result).toContain(
      `bash deploy/yandex/access/cloud-shell.sh '${sub}'`,
    );
    expect(result).not.toContain("add-access-binding");
    const commands = result.split("```bash\n")[1].split("```")[0];
    expect(Bun.spawnSync(["bash", "-n", "-c", commands]).exitCode).toBe(0);
  }
});

test("drift exchanges the GitHub token only with IAM and makes two Gateway GETs", async () => {
  const { result, calls, value } = await simulate();
  expect(result).toStartWith("PASS:");
  expect(calls).toHaveLength(4);
  const [github, iam, metadata, spec] = calls;
  const oidc = new URL(github.url);
  expect(oidc.searchParams.get("audience")).toBe(claims.aud);
  expect(oidc.searchParams.get("api-version")).toBe("2");
  expect(github.headers.get("Authorization")).toBe("Bearer private-request");
  expect(iam.url).toBe("https://auth.yandex.cloud/oauth/token");
  expect(iam.method).toBe("POST");
  expect(iam.headers.has("Authorization")).toBe(false);
  const params = new URLSearchParams(await iam.text());
  expect(params.get("audience")).toBe(checker);
  expect(params.get("subject_token")).toBe(value);
  expect(params.get("subject_token_type")).toBe(
    "urn:ietf:params:oauth:token-type:id_token",
  );
  expect(metadata.url).toBe(
    "https://serverless-apigateway.api.cloud.yandex.net/apigateways/v1/apigateways/" +
      gatewayID,
  );
  expect(spec.url).toBe(metadata.url + ":spec");
  for (const call of [metadata, spec]) {
    expect(call.method).toBe("GET");
    expect(call.headers.get("Authorization")).toBe("Bearer private-iam");
  }
});

test("unexpected contexts and unsafe inputs stop before IAM", async () => {
  for (const inputs of [
    { MODE: "apply" },
    { YC_GATEWAY_CHECKER_ID: "" },
    { YC_GATEWAY_CHECKER_ID: storefront },
    { YC_GATEWAY_CHECKER_ID: checker + ";echo private" },
    {
      ACTIONS_ID_TOKEN_REQUEST_URL:
        "https://actions.githubusercontent.com.example.invalid/",
    },
  ]) {
    const { result, calls } = await simulate({ inputs });
    expect(result).toStartWith("ERROR:");
    expect(calls).toHaveLength(0);
  }
  for (const identity of [
    { ref: "refs/heads/dev" },
    { event_name: "pull_request" },
    { iss: "private" },
    { aud: "private" },
    { repository_id: "1" },
    { repository_owner_id: "2" },
    { workflow_ref: "other" },
    { workflow_sha: "b".repeat(40) },
    { sha: "f".repeat(40) },
    { sub: "repo:dr-aw/tireshop:environment:production" },
    { sub: "repo:dr-aw/tireshop:ref:refs/heads/*" },
  ]) {
    const { result, calls } = await simulate({ identity });
    expect(result).toStartWith("ERROR:");
    expect(calls).toHaveLength(1);
  }
});

test("drift rejects failed reads, mismatched spec ID and unexpected routes without exposing responses", async () => {
  for (let n = 0; n < 4; n++) {
    const { result, calls } = await simulate({
      responses: { [n]: new Response("private", { status: 403 }) },
    });
    expect(result).toStartWith("ERROR:");
    expect(calls).toHaveLength(n + 1);
  }
  for (const data of [
    new Error("private"),
    { apiGatewayId: "other", openapiSpec: gateway.yaml },
  ]) {
    const { result } = await simulate({ responses: { 3: data } });
    expect(result).toStartWith("ERROR:");
  }
  const { result } = await simulate({
    responses: {
      3: {
        apiGatewayId: gatewayID,
        openapiSpec: gateway.yaml + "  /private: {}\n",
      },
    },
  });
  expect(result).toStartWith("DRIFT:");
});
