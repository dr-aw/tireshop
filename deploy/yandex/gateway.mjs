// Offline assembly. The reviewed route definitions stay in Git, addresses live in services.json.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const services = ["catalog", "requests", "exchange"];
const integration = "x-yc-apigateway-integration";
const extension = "x-yc-apigateway";

function hostname(origin) {
  if (
    typeof origin !== "string" ||
    !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(origin)
  )
    throw Error("Expected a service HTTPS origin without a path");
  return new URL(origin).hostname;
}

export function render(template, urls) {
  const doc = Bun.YAML.parse(template);
  if (
    !doc.openapi?.startsWith("3.") ||
    !doc.paths ||
    doc.servers ||
    doc[extension]?.variables
  )
    throw Error(
      "Expected OpenAPI 3 with servers and variables supplied by the renderer",
    );

  const variables = {};
  for (const name of services) {
    const host = hostname(urls[name]);
    variables[name + "_host"] = { default: host };
    const path = `/api/${name}/revision`;
    const target = doc.paths[path]?.get?.[integration];
    if (
      target?.type !== "http" ||
      target.url !== "https://${var." + name + "_host}" + path
    )
      throw Error("Missing or invalid GET " + path);
  }
  const servers = [urls.gateway_default, urls.gateway].map((url) => ({
    url: "https://" + hostname(url),
  }));
  for (const [path, item] of Object.entries(doc.paths)) {
    if (!path.startsWith("/api/")) continue;
    for (const operation of Object.values(item)) {
      const target = operation[integration];
      const ref = target?.url?.match(
        /^https:\/\/(\$\{var\.(\w+_host)\})(\/.*)$/,
      );
      if (
        target?.type !== "http" ||
        !ref ||
        !Object.hasOwn(variables, ref[2]) ||
        ref[3] !== path.replace(/\+\}$/, "}")
      )
        throw Error("Invalid integration for " + path);
      if (target.headers && target.headers.Host !== ref[1])
        throw Error("Host must match the service variable for " + path);
    }
  }
  const { paths, ...metadata } = doc;
  metadata.servers = servers;
  metadata[extension] = { ...doc[extension], variables };
  const spec = { ...metadata, paths };
  const yaml = Bun.YAML.stringify(spec, null, 2) + "\n";
  if (!isDeepStrictEqual(spec, Bun.YAML.parse(yaml)))
    throw Error("Rendering changed the gateway configuration");
  return yaml;
}

export function projectGateway() {
  const urls = JSON.parse(read("../environments/services.json"));
  return { urls, yaml: render(read("gateway.openapi.yaml"), urls) };
}

if (import.meta.main) process.stdout.write(projectGateway().yaml);
