import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { projectGateway } from "./gateway.mjs";

// Compare parsed documents. Mapping order is immaterial, array order isn't.
export function compare(before, after) {
  const parse = (text) => {
    const doc = Bun.YAML.parse(text);
    if (
      !doc?.openapi?.startsWith("3.") ||
      !doc.paths ||
      typeof doc.paths !== "object" ||
      Array.isArray(doc.paths) ||
      !Object.keys(doc.paths).length
    )
      throw Error("Invalid OpenAPI");
    return doc;
  };
  const { paths: oldPaths, ...oldConfig } = parse(before);
  const { paths, ...config } = parse(after);
  const keys = Object.keys(paths);
  return {
    paths: keys.length,
    added: keys.filter((key) => !Object.hasOwn(oldPaths, key)),
    removed: Object.keys(oldPaths).filter((key) => !Object.hasOwn(paths, key)),
    changed: keys.filter(
      (key) =>
        Object.hasOwn(oldPaths, key) &&
        !isDeepStrictEqual(oldPaths[key], paths[key]),
    ),
    config: !isDeepStrictEqual(oldConfig, config),
  };
}

export function pullRequestSummary(diff) {
  const lines = [
    "### Yandex API Gateway",
    "",
    `Путей после слияния — ${diff.paths}. Сравнение двух сборок из Git без доступа к облаку.`,
    "",
  ];
  for (const [label, paths] of [
    ["Добавлено", diff.added],
    ["Удалено", diff.removed],
    ["Изменено", diff.changed],
  ]) {
    const names = paths.map((path) =>
      /^\/[a-zA-Z0-9_./{}+-]*$/.test(path) ? "`" + path + "`" : "(см. diff)",
    );
    lines.push(`- ${label} — ${paths.length} ${names.join(", ")}`.trimEnd());
  }
  if (diff.config)
    lines.push(
      "- Изменены поля вне `paths`. Сверьте серверы, переменные и описание.",
    );
  return lines.join("\n");
}

function yc(command, id) {
  const args = ["serverless", "api-gateway", command, "--id", id, "--no-pager"];
  if (command === "get") args.push("--format", "json");
  const output = execFileSync("yc", args, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return command === "get" ? JSON.parse(output) : output;
}

export function gatewayId(urls) {
  return urls.gateway_default.match(
    /^https:\/\/([a-z0-9]{20})\.[a-z0-9-]+\.apigw\.yandexcloud\.net$/,
  )?.[1];
}

// Never print the export, client errors, variable values or unknown cloud paths.
export async function checkLive({ urls, yaml }, read = yc) {
  const id = gatewayId(urls);
  if (!id) return "ERROR: check gateway_default in services.json";
  let stage = "get";
  try {
    const meta = await read(stage, id);
    if (meta.id !== id || "https://" + meta.domain !== urls.gateway_default)
      return "ERROR: unexpected Gateway ID or default domain";
    if (meta.status !== "ACTIVE") return "ERROR: Gateway is not ACTIVE";
    const domains = meta.attached_domains ?? meta.attachedDomains;
    if (
      !domains?.some(
        (item) =>
          item.enabled === true && "https://" + item.domain === urls.gateway,
      )
    )
      return "DRIFT: public domain is missing or disabled";
    if (Object.keys(meta.variables ?? {}).length || meta.canary)
      return "DRIFT: check external variables or canary settings";

    stage = "get-spec";
    const current = await read(stage, id);
    stage = "OpenAPI";
    const { paths, added, removed, changed, config } = compare(current, yaml);
    if (added.length || removed.length || changed.length || config)
      return `DRIFT: cloud to Git added=${added.length} removed=${removed.length} changed=${changed.length} config=${config}`;
    return `PASS: Gateway ACTIVE, domains match, ${paths} paths, no OpenAPI changes`;
  } catch (err) {
    if (read === yc && err?.code === "ENOENT")
      return "ERROR: yc not installed, see docs/guides/gateway-revisions.md";
    if (stage === "OpenAPI") return "ERROR: unreadable Gateway OpenAPI";
    if (read !== yc)
      return `ERROR: Gateway ${stage} failed, check the Gateway ID and api-gateway.viewer`;
    return `ERROR: yc serverless api-gateway ${stage} failed, check yc profile and api-gateway.viewer`;
  }
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2);
  const gateway = projectGateway();
  if (mode === "live" && !args.length) {
    const result = await checkLive(gateway);
    console.log(result);
    if (!result.startsWith("PASS:")) process.exitCode = 1;
  } else if (mode === "pr" && !args.length) {
    console.log(
      pullRequestSummary(compare(await Bun.stdin.text(), gateway.yaml)),
    );
  } else {
    throw Error("Expected live or pr");
  }
}
