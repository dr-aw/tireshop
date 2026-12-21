// Terraform embeds this module in the approval trigger. Never import the checkout.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const project = "tireshop-513806";
const location = "projects/" + project + "/locations/europe-west4";
const registry =
  "europe-west4-docker.pkg.dev/" + project + "/migrations/migrator";
const github = "https://api.github.com/repos/dr-aw/tireshop";
const run = "https://run.googleapis.com/v2/";
const builds = "https://cloudbuild.googleapis.com/v1/" + location + "/builds";
const job = run + location + "/jobs/tireshop-migrator";

async function read(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok)
    throw new Error("Request failed: " + url + " " + response.status);
  return response.json();
}

export async function promote(
  { REVISION, BUILDER_ID, BRANCH },
  request = read,
  wait = sleep,
) {
  assert.match(REVISION, /^[a-f0-9]{40}$/);
  assert.match(BUILDER_ID, /^[a-f0-9-]{36}$/);
  assert.equal(BRANCH, "main");
  const identity = await request(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    { headers: { "Metadata-Flavor": "Google" } },
  );
  const headers = {
    Authorization: "Bearer " + identity.access_token,
    "Content-Type": "application/json",
  };
  const get = (url) => request(url, { headers });
  // Both triggers observe the same push. Never use the last successful build of another revision.
  const filter = encodeURIComponent('trigger_id="' + BUILDER_ID + '"');
  const results = await get(builds + "?pageSize=100&filter=" + filter);
  const build = results.builds?.find(
    (b) =>
      b.buildTriggerId === BUILDER_ID &&
      b.substitutions?.COMMIT_SHA === REVISION &&
      b.substitutions.BRANCH_NAME === "main",
  );
  assert.equal(
    build?.status,
    "SUCCESS",
    "Wait for the matching migration build before approval",
  );
  const source = build.sourceProvenance?.resolvedConnectedRepository;
  if (source)
    assert.equal(source.revision, REVISION, "Unexpected source revision");
  assert.equal(build.results.images.length, 1);
  const { name, digest } = build.results.images[0];
  assert.equal(name, registry + ":" + REVISION);
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  const bundle = Buffer.from(
    build.results.buildStepOutputs[0],
    "base64",
  ).toString();
  assert.match(bundle, /^[0-9a-f]{64}$/);

  const live = await get(job);
  assert.ok(
    live.etag &&
      !live.reconciling &&
      live.terminalCondition.state === "CONDITION_SUCCEEDED",
  );
  const task = live.template.template;
  assert.equal(
    task.serviceAccount,
    "tireshop-migrator@" + project + ".iam.gserviceaccount.com",
  );
  assert.equal(task.containers.length, 1);
  const container = task.containers[0];
  assert.ok(
    !container.command?.length && !container.args?.length,
    "Job is not in migration mode",
  );
  const variables = container.env.filter((e) => e.name === "MIGRATION_BUNDLE");
  assert.equal(variables.length, 1);
  assert.match(variables[0].value, /^[0-9a-f]{64}$/);

  const ci = await request(
    github +
      "/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=" +
      REVISION +
      "&per_page=1",
  );
  const latest = ci.workflow_runs[0];
  assert.ok(
    latest?.head_sha === REVISION && latest.conclusion === "success",
    "Wait for main CI",
  );
  assert.equal(
    (await request(github + "/git/ref/heads/main")).object.sha,
    REVISION,
    "Superseded main",
  );
  const image = registry + "@" + digest;
  if (container.image === image && variables[0].value === bundle) return;
  // Jobs.patch accepts the full template and etag. Never copy execution tokens.
  container.image = image;
  variables[0].value = bundle;
  const {
    etag,
    template,
    labels,
    annotations,
    launchStage,
    binaryAuthorization,
  } = live;
  let operation = await request(job, {
    method: "PATCH",
    headers,
    body: JSON.stringify({
      etag,
      template,
      labels,
      annotations,
      launchStage,
      binaryAuthorization,
    }),
  });
  assert.match(
    operation.name,
    /^projects\/[a-z0-9-]+\/locations\/europe-west4\/operations\/[a-zA-Z0-9_-]+$/,
  );
  for (let attempt = 0; !operation.done && attempt < 60; attempt++) {
    await wait(5000);
    operation = await get(run + operation.name);
  }
  assert.ok(
    operation.done && !operation.error,
    "Job update failed or timed out",
  );
  const updated = await get(job);
  const actual = updated.template.template.containers[0];
  assert.ok(
    !updated.reconciling &&
      updated.terminalCondition.state === "CONDITION_SUCCEEDED",
  );
  assert.equal(actual.image, image);
  assert.equal(
    actual.env.find((e) => e.name === "MIGRATION_BUNDLE")?.value,
    bundle,
  );
  console.log("Approved migration image", REVISION, image, bundle);
}
