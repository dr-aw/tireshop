import assert from "node:assert/strict";
import { test } from "node:test";
import { promote } from "../promote.mjs";

const sha = "a".repeat(40);
const builder = "11111111-1111-1111-1111-111111111111";
const bundle = "c".repeat(64);
const image = "europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator";
const digest = "sha256:" + "d".repeat(64);
const options = { REVISION: sha, BUILDER_ID: builder, BRANCH: "main" };

function fixture() {
  const build = {
    status: "SUCCESS",
    buildTriggerId: builder,
    substitutions: { COMMIT_SHA: sha, BRANCH_NAME: "main" },
    sourceProvenance: { resolvedConnectedRepository: { revision: sha } },
    results: {
      images: [{ name: image + ":" + sha, digest }],
      buildStepOutputs: [Buffer.from(bundle).toString("base64")],
    },
  };
  const job = {
    etag: "ready",
    terminalCondition: { state: "CONDITION_SUCCEEDED" },
    runExecutionToken: "never-copy",
    startExecutionToken: "never-copy",
    template: {
      template: {
        serviceAccount:
          "tireshop-migrator@tireshop-513806.iam.gserviceaccount.com",
        containers: [
          {
            image: image + "@sha256:" + "0".repeat(64),
            env: [
              { name: "MIGRATION_BUNDLE", value: "1".repeat(64) },
              { name: "PGSSLROOTCERT", value: "/etc/ca/value" },
            ],
          },
        ],
        volumes: [{ name: "ca" }],
      },
    },
  };
  const data = { build, job, head: sha, ci: "success", patches: [] };
  const name = "projects/123/locations/europe-west4/operations/test";
  data.request = async (url, config = {}) => {
    if (url.startsWith("http://metadata.google.internal/"))
      return { access_token: "fixture" };
    if (url.startsWith("https://api.github.com/")) {
      assert.equal(config.headers, undefined);
      if (url.includes("/actions/"))
        return { workflow_runs: [{ head_sha: sha, conclusion: data.ci }] };
      return { object: { sha: data.head } };
    }
    assert.equal(config.headers.Authorization, "Bearer fixture");
    if (url.includes("/builds?")) return { builds: [build] };
    if (url.endsWith(name)) return { name, done: true, error: data.error };
    assert.ok(url.endsWith("/jobs/tireshop-migrator"));
    if (!config.method) return structuredClone(data.job);
    assert.equal(config.method, "PATCH");
    const patch = JSON.parse(config.body);
    data.patches.push(patch);
    data.job.template = patch.template;
    return { name };
  };
  data.run = () => promote(options, data.request, async () => {});
  return data;
}

test("approved result updates only the digest and bundle, retry is a no-op", async () => {
  const f = fixture();
  const expected = structuredClone(f.job.template);
  expected.template.containers[0].image = image + "@" + digest;
  expected.template.containers[0].env[0].value = bundle;
  await f.run();
  await f.run();
  assert.deepEqual(f.patches, [{ etag: "ready", template: expected }]);
});
for (const [reason, mutate] of Object.entries({
  "wrong source": (f) =>
    (f.build.sourceProvenance.resolvedConnectedRepository.revision = "0".repeat(
      40,
    )),
  "other branch": (f) => (f.build.substitutions.BRANCH_NAME = "dev"),
  "wrong trigger": (f) => (f.build.buildTriggerId = "untrusted"),
  "other commit": (f) => (f.build.substitutions.COMMIT_SHA = "0".repeat(40)),
  "failed build": (f) => (f.build.status = "FAILURE"),
  "mutable image": (f) => (f.build.results.images[0].digest = "latest"),
  "unrelated image": (f) => (f.build.results.images[0].name = "another"),
  "missing bundle": (f) => (f.build.results.buildStepOutputs = []),
  "failed CI": (f) => (f.ci = "failure"),
  "superseded main": (f) => (f.head = "stale"),
  "check mode": (f) => (f.job.template.template.containers[0].args = ["check"]),
  "missing etag": (f) => delete f.job.etag,
}))
  test("reject " + reason, async () => {
    const f = fixture();
    mutate(f);
    await assert.rejects(f.run);
    assert.equal(f.patches.length, 0);
  });
test("accept a trigger result without optional source provenance", async () => {
  const f = fixture();
  delete f.build.sourceProvenance;
  await f.run();
  assert.equal(f.patches.length, 1);
});

test("failed update is not retried", async () => {
  const f = fixture();
  f.error = { code: 1 };
  await assert.rejects(f.run);
  assert.equal(f.patches.length, 1);
});
