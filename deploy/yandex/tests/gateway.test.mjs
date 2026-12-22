import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { render } from "../gateway.mjs";

const template = readFileSync(
  new URL("../gateway.openapi.yaml", import.meta.url),
  "utf8",
);
const api = "x-yc-apigateway-integration";
const any = "x-yc-apigateway-any-method";
const urls = {
  catalog: "https://catalog.example.invalid",
  requests: "https://requests.example.invalid",
  exchange: "https://exchange.example.invalid",
  gateway: "https://gateway.example.invalid",
  gateway_default: "https://default.example.invalid",
};

function resolve(urls) {
  const text = render(template, urls);
  const vars = Bun.YAML.parse(text)["x-yc-apigateway"].variables;
  return Bun.YAML.parse(
    text.replaceAll(/\$\{var\.(\w+)\}/g, (_, key) => vars[key].default),
  );
}

test("all API routes use their own service and preserve parameters, headers and query", () => {
  const { paths, servers } = resolve(urls);
  expect(servers).toEqual([
    { url: urls.gateway_default },
    { url: urls.gateway },
  ]);
  for (const [path, name, method] of [
    ["/api/products", "catalog", "get"],
    ["/api/products/{rest+}", "catalog", "get"],
    ["/api/admin/products", "catalog", any],
    ["/api/admin/products/{rest+}", "catalog", any],
    ["/api/admin/materials", "catalog", any],
    ["/api/admin/materials/{rest+}", "catalog", any],
    ["/api/admin/exchange", "exchange", any],
    ["/api/admin/exchange/{rest+}", "exchange", any],
    ["/api/admin/{rest+}", "requests", any],
    ["/api/requests", "requests", "post"],
  ]) {
    const target = paths[path][method][api];
    expect(target.url).toBe(urls[name] + path.replace("{rest+}", "{rest}"));
    if (method !== "get")
      expect(target.headers).toEqual({
        "*": "*",
        Host: new URL(urls[name]).hostname,
      });
    if (method !== "post") expect(target.query).toEqual({ "*": "*" });
  }
  for (const name of ["catalog", "exchange", "requests"]) {
    const path = "/api/" + name + "/revision";
    expect(paths[path].get[api]).toEqual({
      type: "http",
      url: urls[name] + path,
    });
  }
});

test("a move changes URL and Host together without changing storefront routes", () => {
  const prev = resolve(urls).paths;
  const next = resolve({
    ...urls,
    exchange: "https://new.example.invalid",
  }).paths;
  expect(next["/api/admin/exchange"][any][api].headers.Host).toBe(
    "new.example.invalid",
  );
  expect(next["/api/exchange/revision"].get[api].url).toBe(
    "https://new.example.invalid/api/exchange/revision",
  );
  for (const path of [
    "/",
    "/about",
    "/blog",
    "/blog/{slug}",
    "/contacts",
    "/cart",
    "/catalog/{page+}",
    "/products/{id}",
    "/administrator",
    "/{path+}",
  ]) {
    expect(next[path].get[api].type).toBe("object_storage");
    expect(next[path]).toEqual(prev[path]);
  }
  expect(next["/{path+}"].get[api].error_object).toEqual({
    object: "404.html",
    statusCode: 404,
  });
});

test("refuse stale hosts, missing probes, hardcoded addresses and malformed origins", () => {
  for (const broken of [
    template.replace("/api/catalog/revision:", "/api/catalog/missing:"),
    template.replace("Host: '${var.catalog_host}'", "Host: 'old.invalid'"),
    template.replace("https://${var.requests_host}", "https://old.invalid"),
  ])
    expect(() => render(broken, urls)).toThrow();
  for (const catalog of [
    null,
    "http://foo.invalid",
    "https://user@host.invalid",
    "https://host.invalid/api",
  ])
    expect(() => render(template, { ...urls, catalog })).toThrow();
});
