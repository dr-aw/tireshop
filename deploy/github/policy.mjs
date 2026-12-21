// GET only. Emit separate REST payloads for the owner to inspect and install.
import { writeFileSync, mkdirSync } from "node:fs";

const environments = ["production", "storefront", "agent-publisher"];
const repository = "dr-aw/tireshop";
const publisher = Number(process.env.AGENT_APP_ID);
const hasPublisher = Number.isSafeInteger(publisher) && publisher > 0;
const ruleset = (name, target, include, rules, bypass_actors = []) => ({
  name,
  target,
  enforcement: "active",
  bypass_actors,
  conditions: { ref_name: { include, exclude: [] } },
  rules,
});
const policies = [
  ...["dev", "main"].map((branch) =>
    ruleset(
      "ci-" + branch,
      "branch",
      ["refs/heads/" + branch],
      [
        { type: "deletion" },
        { type: "non_fast_forward" },
        {
          type: "pull_request",
          parameters: {
            allowed_merge_methods: ["merge"],
            required_approving_review_count: 0,
            dismiss_stale_reviews_on_push: false,
            require_code_owner_review: false,
            require_last_push_approval: false,
            required_review_thread_resolution: true,
          },
        },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [
              { context: "CI result", integration_id: 15368 },
            ],
            strict_required_status_checks_policy: branch === "dev",
          },
        },
      ],
    ),
  ),
  ruleset(
    "owner-main",
    "branch",
    ["refs/heads/main"],
    [{ type: "update" }],
    [{ actor_type: "User", actor_id: 170372128, bypass_mode: "pull_request" }],
  ),
  ruleset(
    "immutable-releases",
    "tag",
    ["refs/tags/v*", "refs/tags/production/*"],
    [{ type: "update" }, { type: "deletion" }],
  ),
  ruleset(
    "production-publisher",
    "tag",
    ["refs/tags/production/*"],
    [{ type: "creation" }],
    [{ actor_type: "Integration", actor_id: publisher, bypass_mode: "always" }],
  ),
];

// Ignore response metadata and extra restrictions. Match the complete set of
// branch patterns, allowed merge methods and exceptions, including empty lists.
function matches(actual, expected) {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item) => actual.some((value) => matches(value, item)))
    );
  }
  if (expected && typeof expected === "object") {
    return Object.entries(expected).every(([key, value]) =>
      matches(actual?.[key], value),
    );
  }
  return actual === expected;
}

export async function audit(get, owner = false) {
  const errors = [];
  const repo = await get("");
  if (repo.default_branch !== "main" || repo.owner.id !== 170372128)
    errors.push("owner / default branch");
  const list = await get("/rulesets?includes_parents=false&per_page=100");
  for (const { bypass_actors, rules, ...base } of policies) {
    const found = list.filter((rule) => rule.name === base.name);
    if (found.length !== 1) {
      errors.push(base.name);
      continue;
    }
    const actual = await get("/rulesets/" + found[0].id);
    if (
      !matches(actual, base) ||
      !rules.every((rule) => actual.rules.some((r) => matches(r, rule))) ||
      ((owner || actual.bypass_actors !== undefined) &&
        (!matches(actual.bypass_actors, bypass_actors) ||
          (base.name === "production-publisher" && !hasPublisher)))
    ) {
      errors.push(base.name);
    }
  }
  const all = await get("/environments?per_page=100");
  for (const name of environments) {
    const env = all.environments.find((e) => e.name === name);
    if (
      !env?.deployment_branch_policy?.custom_branch_policies ||
      env.deployment_branch_policy.protected_branches !== false
    ) {
      errors.push(name + " → main");
      continue;
    }
    const path = "/environments/" + name;
    const rules = await get(path + "/deployment-branch-policies?per_page=100");
    if (
      rules.total_count !== 1 ||
      !matches(rules.branch_policies, [{ name: "main", type: "branch" }])
    ) {
      errors.push(name + " → main");
    }
    if (!owner) continue;
    const required = {
      production: [
        [
          "GCP_WORKLOAD_IDENTITY_PROVIDER",
          "GCP_DEPLOY_SERVICE_ACCOUNT",
          "GCP_TF_STATE_BUCKET",
        ],
        [],
      ],
      storefront: [
        ["SITE_ORIGIN", "VITE_MEDIA_BASE_URL", "YANDEX_STATIC_BUCKET"],
        ["YANDEX_STATIC_ACCESS_KEY_ID", "YANDEX_STATIC_SECRET_ACCESS_KEY"],
      ],
      "agent-publisher": [["AGENT_APP_ID"], ["AGENT_APP_PRIVATE_KEY"]],
    };
    for (const [i, kind] of ["variables", "secrets"].entries()) {
      const rows = (await get(path + "/" + kind + "?per_page=100"))[kind];
      if (name === "production" && kind === "secrets") {
        for (const key of ["AIVEN_CA", "AIVEN_MIGRATION_PASSWORD"]) {
          if (rows.some((row) => row.name === key))
            errors.push("Remove production/" + key);
        }
      }
      for (const key of required[name][i]) {
        const row = rows.find((r) => r.name === key);
        if (
          !row ||
          (kind === "variables" && !row.value?.trim()) ||
          (key === "AGENT_APP_ID" && Number(row.value) !== publisher)
        )
          errors.push(name + "/" + key);
      }
    }
  }
  return errors;
}

async function main() {
  const [mode, dir] = process.argv.slice(2);
  if (mode === "export") {
    if (!dir || !hasPublisher)
      throw Error("Specify numeric AGENT_APP_ID and an output directory");
    mkdirSync(dir, { recursive: true });
    for (const rule of policies) {
      writeFileSync(
        dir + "/" + rule.name + ".json",
        JSON.stringify(rule, null, 2) + "\n",
        { flag: "wx" },
      );
    }
    return;
  }
  const owner = mode === "owner";
  if (
    process.env.GITHUB_REPOSITORY &&
    process.env.GITHUB_REPOSITORY !== repository
  )
    throw Error("Policy belongs to " + repository);
  if (mode !== "public" && !owner)
    throw Error("Expected public, owner or export");
  if (owner && (!hasPublisher || !process.env.GH_TOKEN))
    throw Error("Owner audit requires GH_TOKEN and AGENT_APP_ID");
  const errors = await audit(async (path) => {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10",
    };
    if (owner) headers.Authorization = "Bearer " + process.env.GH_TOKEN;
    const res = await fetch(
      "https://api.github.com/repos/" + repository + path,
      { headers, redirect: "error", signal: AbortSignal.timeout(15000) },
    );
    if (!res.ok) throw Error("GitHub API " + path + " returned " + res.status);
    return res.json();
  }, owner);
  if (!owner)
    console.log(
      "Public checks exclude hidden bypass lists and private configuration. Run owner audit before activation.",
    );
  if (errors.length)
    throw Error("GitHub policy mismatch: " + errors.join(", "));
  console.log("GitHub policy checks passed (" + mode + ")");
}

if (import.meta.main === undefined) throw Error("Use the locked Node version");
if (import.meta.main)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
