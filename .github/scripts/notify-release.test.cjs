const assert = require("node:assert/strict");
const { test } = require("node:test");
const notify = require("./notify-release.cjs");
const version = "1.2.1",
  revision = "a".repeat(40);
const marker = {
  schema_version: 2,
  release: version,
  code: revision,
  objects: { "index.html": {} },
};
const url = "https://tireshop-requests-123.europe-west4.run.app";

test("only a confirmed release can request a GitHub identity", async () => {
  const core = { getIDToken: assert.fail };
  for (const changes of [
    { marker: { pending: true } },
    { version: "1.2.0" },
    { revision: "b".repeat(40) },
    { marker: { ...marker, objects: {} } },
    { url: "https://example.invalid" },
  ]) {
    await assert.rejects(
      notify({ version, revision, marker, url, core, ...changes }, assert.fail),
      /Publication does not match/,
    );
  }
});

test("bind the identity to the published version without forwarding credentials", async () => {
  const core = {
    async getIDToken(audience) {
      assert.equal(audience, "urn:tireshop:release:1.2.1");
      return "synthetic";
    },
  };
  const args = { core, revision, version, url, marker };
  await notify(args, async (target, options) => {
    assert.equal(target, url + "/internal/notifications/release");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer synthetic");
    assert.deepEqual(JSON.parse(options.body), { version, revision });
    return Response.json({ ok: true });
  });
  await assert.rejects(
    notify(args, async () => new Response("", { status: 403 })),
    /HTTP 403/,
  );
});
