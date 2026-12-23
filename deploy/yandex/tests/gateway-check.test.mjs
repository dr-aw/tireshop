import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkLive, compare, pullRequestSummary } from "../gateway-check.mjs";
import { projectGateway } from "../gateway.mjs";

const id = "a".repeat(20);
const domain = id + ".example.apigw.yandexcloud.net";
const urls = {
  gateway_default: "https://" + domain,
  gateway: "https://shop.invalid",
};
const meta = {
  id,
  domain,
  status: "ACTIVE",
  attached_domains: [{ domain: "shop.invalid", enabled: true }],
};
const spec = {
  openapi: "3.0.0",
  servers: [{ url: urls.gateway_default }, { url: urls.gateway }],
  paths: {
    "/": { get: {} },
    "/api/example": { get: { operationId: "Example" } },
  },
};
const yaml = Bun.YAML.stringify(spec);
const gateway = { urls, yaml };

test("the live check only reads the selected Gateway and ignores formatting and map order", async () => {
  const calls = [];
  const result = await checkLive(gateway, (op, target) => {
    calls.push([op, target]);
    if (op === "get") return meta;
    return JSON.stringify({
      paths: spec.paths,
      servers: spec.servers,
      openapi: spec.openapi,
    });
  });
  expect(calls).toEqual([
    ["get", id],
    ["get-spec", id],
  ]);
  expect(result).toMatch(/^PASS: .*2 paths/);
});

test("a different Gateway, inactive domain, overrides or canary stop before the export", async () => {
  for (const change of [
    { id: "other" },
    { domain: "other.invalid" },
    { status: "UPDATING" },
    { attached_domains: [] },
    { attached_domains: [{ domain: "shop.invalid", enabled: false }] },
    { attached_domains: [{ domain: "other.invalid", enabled: true }] },
    { variables: { catalog_host: "private" } },
    { canary: { weight: 1 } },
  ]) {
    const calls = [];
    const result = await checkLive(gateway, (op) => {
      calls.push(op);
      return { ...meta, ...change };
    });
    expect(calls).toEqual(["get"]);
    expect(result).toMatch(/^(ERROR|DRIFT):/);
    expect(result).not.toContain("private");
  }
  let called = false;
  const bad = {
    ...gateway,
    urls: { ...urls, gateway_default: "https://other.invalid" },
  };
  expect(
    await checkLive(bad, () => {
      called = true;
    }),
  ).toStartWith("ERROR:");
  expect(called).toBe(false);
});

test("no unknown route, CLI error, failed export or parse error appears in the live report", async () => {
  for (const data of [
    "private: [",
    "private",
    "",
    "openapi: 3.0.0\npaths: {}",
  ]) {
    const result = await checkLive(gateway, (op) =>
      op === "get" ? meta : data,
    );
    expect(result).toBe("ERROR: unreadable Gateway OpenAPI");
  }
  const other = JSON.stringify({ ...spec, paths: { "/private": { get: {} } } });
  expect(await checkLive(gateway, (op) => (op === "get" ? meta : other))).toBe(
    "DRIFT: cloud to Git added=2 removed=1 changed=0 config=false",
  );
  const reordered = JSON.stringify({
    ...spec,
    servers: [...spec.servers].reverse(),
  });
  expect(
    await checkLive(gateway, (op) => (op === "get" ? meta : reordered)),
  ).toBe("DRIFT: cloud to Git added=0 removed=0 changed=0 config=true");
});

test("the PR summary distinguishes changed routes from server changes and escapes Markdown", () => {
  const after = JSON.stringify({
    ...spec,
    paths: {
      "/": { get: { target: "private" } },
      "/new": {},
      "/bad](https://private)": {},
    },
  });
  const diff = compare(yaml, after);
  expect(diff.changed).toEqual(["/"]);
  expect(diff.added).toHaveLength(2);
  expect(diff.removed).toEqual(["/api/example"]);
  expect(diff.config).toBe(false);
  const message = pullRequestSummary(diff);
  expect(message).toContain("/new");
  expect(message).toContain("/api/example");
  expect(message).not.toContain("private");
});

test("CLI success, drift and command failure use only a synthetic yc, with no diagnostic leak", () => {
  const dir = mkdtempSync(join(tmpdir(), "gateway-"));
  try {
    const { urls, yaml } = projectGateway();
    const domain = new URL(urls.gateway_default).hostname;
    const name = domain.split(".")[0];
    writeFileSync(
      join(dir, "yc"),
      `#!/bin/sh
case "$*" in
  "serverless api-gateway get --id ${name} --no-pager --format json") printf '%s' "$META" ;;
  "serverless api-gateway get-spec --id ${name} --no-pager")
    if [ -z "$SPEC" ]; then echo private >&2; exit 1; fi
    printf '%s' "$SPEC" ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o700 },
    );
    for (const [value, status, prefix] of [
      [yaml, 0, "PASS:"],
      [JSON.stringify(spec), 1, "DRIFT:"],
      ["", 1, "ERROR:"],
    ]) {
      const result = Bun.spawnSync(
        [process.execPath, "deploy/yandex/gateway-check.mjs", "live"],
        {
          env: {
            PATH: dir,
            HOME: dir,
            SPEC: value,
            META: JSON.stringify({
              ...meta,
              id: name,
              domain,
              attached_domains: [
                { domain: new URL(urls.gateway).hostname, enabled: true },
              ],
            }),
          },
        },
      );
      expect(result.exitCode).toBe(status);
      expect(result.stdout.toString()).toStartWith(prefix);
      expect(result.stdout.toString()).not.toContain("private");
      expect(result.stderr.toString()).toBe("");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
