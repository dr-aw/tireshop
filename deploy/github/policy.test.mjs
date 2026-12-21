import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

process.env.AGENT_APP_ID = "456";
const { audit } = await import("./policy.mjs");
const dir = mkdtempSync(tmpdir() + "/policy-");
const responses = {
  "": { default_branch: "main", owner: { id: 170372128 } },
  "/environments?per_page=100": { environments: [] },
  "/rulesets?includes_parents=false&per_page=100": [],
};
try {
  execFileSync(process.execPath, ["deploy/github/policy.mjs", "export", dir]);
  for (const [id, file] of readdirSync(dir).sort().entries()) {
    const policy = JSON.parse(readFileSync(dir + "/" + file));
    responses["/rulesets/" + id] = policy;
    responses["/rulesets?includes_parents=false&per_page=100"].push({
      id,
      name: policy.name,
    });
  }
} finally {
  rmSync(dir, { recursive: true });
}
for (const name of ["storefront", "agent-publisher", "production"]) {
  responses["/environments?per_page=100"].environments.push({
    name,
    deployment_branch_policy: {
      protected_branches: false,
      custom_branch_policies: true,
    },
  });
  const path = "/environments/" + name;
  responses[path + "/deployment-branch-policies?per_page=100"] = {
    total_count: 1,
    branch_policies: [{ name: "main", type: "branch" }],
  };
  responses[path + "/secrets?per_page=100"] = {
    secrets: [
      "AGENT_APP_PRIVATE_KEY",
      "YANDEX_STATIC_ACCESS_KEY_ID",
      "YANDEX_STATIC_SECRET_ACCESS_KEY",
    ].map((name) => ({ name })),
  };
  responses[path + "/variables?per_page=100"] = {
    variables: [
      "GCP_WORKLOAD_IDENTITY_PROVIDER",
      "GCP_DEPLOY_SERVICE_ACCOUNT",
      "GCP_TF_STATE_BUCKET",
      "AGENT_APP_ID",
      "SITE_ORIGIN",
      "VITE_MEDIA_BASE_URL",
      "YANDEX_STATIC_BUCKET",
    ].map((name) => ({ name, value: "456" })),
  };
}
test("owner checks the private metadata and all five exported rules", async () => {
  assert.equal(
    responses["/rulesets?includes_parents=false&per_page=100"].length,
    5,
  );
  assert.deepEqual(await audit((path) => responses[path], true), []);
});
for (const [label, edit] of Object.entries({
  "disabled ruleset": (data) => {
    data["/rulesets/0"].enforcement = "disabled";
  },
  "untrusted check": (data) => {
    data[
      "/rulesets/0"
    ].rules[3].parameters.required_status_checks[0].integration_id = 42;
  },
  bypass: (data) => {
    data["/rulesets/0"].bypass_actors.push({ actor_id: 42 });
  },
  "missing branch": (data) => {
    data["/rulesets/0"].conditions.ref_name.include = [];
  },
  "tag named main": (data) => {
    data[
      "/environments/production/deployment-branch-policies?per_page=100"
    ].branch_policies[0].type = "tag";
  },
  "missing secrets": (data) => {
    data["/environments/storefront/secrets?per_page=100"].secrets = [];
  },
  "database secret in GitHub": (data) => {
    data["/environments/production/secrets?per_page=100"].secrets.push({
      name: "AIVEN_MIGRATION_PASSWORD",
    });
  },
  "hidden bypass": (data) => {
    delete data["/rulesets/0"].bypass_actors;
  },
})) {
  test("reject " + label, async () => {
    const data = structuredClone(responses);
    edit(data);
    assert.ok((await audit((path) => data[path], true)).length);
    if (label === "hidden bypass")
      assert.deepEqual(await audit((path) => data[path]), []);
  });
}
