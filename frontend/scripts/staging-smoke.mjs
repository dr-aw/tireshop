import assert from "node:assert/strict";

const [, , origin, passwordFile] = process.argv;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
async function call(path, status, options = {}) {
  const reply = await fetch(origin + path, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(reply.status, status, path);
  return reply;
}

const product = "11111111-1111-4111-8111-111111111111";
assert.match(
  await (await call("/products/" + product, 200)).text(),
  /Staging tyre/,
);
await call("/unknown-page", 404);
for (const service of ["products", "requests", "exchange"]) {
  const response = await call("/api/admin/" + service + "/ready", 200);
  assert.equal((await response.json()).status, "ready");
}
const item = await (await call("/api/products/" + product, 200)).json();
assert.equal(item.unit_price_rub, 18000);
const headers = { Origin: origin, "Content-Type": "application/json" };
const order = {
  method: "POST",
  headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
  body: JSON.stringify({
    customer_name: "Staging Buyer",
    phone: "+79000000000",
    items: [
      { product_id: product, quantity: 2, expected_unit_price_rub: 18000 },
    ],
  }),
};
const first = await (await call("/api/requests", 201, order)).json();
const replay = await (await call("/api/requests", 201, order)).json();
assert.ok(first.request_id && replay.request_id === first.request_id);
const admin = { ...headers, "X-Admin-Request": "1" };
const login = await call("/api/admin/login", 200, {
  method: "POST",
  headers: admin,
  body: JSON.stringify({
    username: "smoke",
    password: (await Bun.file(passwordFile).text()).trim(),
  }),
});
const cookies = login.headers.getSetCookie();
assert.deepEqual(cookies.map((cookie) => cookie.split("=")[0]).sort(), [
  "tireshop_admin",
  "tireshop_browser",
]);
admin.Cookie = cookies
  .find((cookie) => cookie.startsWith("tireshop_admin="))
  .split(";")[0];
const sessions = await (
  await call("/api/admin/sessions", 200, { headers: admin })
).json();
assert.equal(sessions.length, 1);
assert.equal(sessions[0].current, true);
const inbox = await (
  await call("/api/admin/notifications/inbox", 200, { headers: admin })
).json();
assert.equal(inbox.unread, true);
assert.deepEqual(
  inbox.items
    .filter((item) => item.kind === "request")
    .map((item) => item.subject),
  [first.request_id],
);
const { request } = await (
  await call("/api/admin/requests/" + first.request_id, 200, { headers: admin })
).json();
assert.equal(request.status, "created");
assert.equal(request.total_rub, 36000);
const exported = await call("/api/admin/exchange/exports", 201, {
  method: "POST",
  headers: admin,
  body: "{}",
});
const report = await exported.json();
assert.equal(report.counts.tyre, 1);
assert.match(report.tyre, /^\/api\/admin\/exchange\/exports\//);
const workbook = await call(report.tyre, 200, { headers: admin });
assert.equal(
  Buffer.from(await workbook.arrayBuffer()).toString("ascii", 0, 2),
  "PK",
);
