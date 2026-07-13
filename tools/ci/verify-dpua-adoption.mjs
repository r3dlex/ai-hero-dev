#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const rootIndex = args.indexOf("--root");
const root = resolve(rootIndex === -1 ? "." : args[rootIndex + 1]);
const requireHosted = args.includes("--require-hosted");
const read = (path) => readFileSync(resolve(root, path), "utf8");

const required = [
  ".prototools",
  ".moon/workspace.yml",
  ".moon/toolchains.yml",
  ".moon/tasks/all.yml",
  ".github/workflows/dpua-moon-ci.yml",
  ".github/workflows/dpua-moon-trusted-ci.yml",
  ".ai/execution/capabilities.json",
  ".ai/execution/github-runner-policy.json",
  ".ai/evidence/dpua-moon-adoption.json",
  ".ai/evidence/dpua-moon-adoption.schema.json",
  "moon.yml",
  "tests/dpua-moon-adoption.test.mjs",
  "tools/ci/github-executor-selector.mjs",
  "tools/ci/verify-dpua-adoption.mjs",
];
for (const path of required) {
  assert.ok(existsSync(resolve(root, path)), `missing adoption artifact: ${path}`);
}

assert.equal(
  read(".prototools"),
  'proto = "0.58.2"\nmoon = "2.4.3"\nnode = "26.5.0"\npnpm = "10.14.0"\n',
  "Proto, Moon, Node, and pnpm must remain exactly pinned",
);

const workspace = read(".moon/workspace.yml");
assert.match(workspace, /projects:\n  ai-hero-dev: '\.'/);
assert.match(read(".gitignore"), /^\.moon\/cache\/$/m, "Moon runtime cache must remain untracked");
for (const snapshot of [
  "cohort-003-project",
  "cohort-003-skill-building",
  "skills",
  "ai-hero-cli",
]) {
  assert.doesNotMatch(workspace, new RegExp(`\\n\\s+${snapshot}:`), `ignored snapshot ${snapshot} must not become Moon membership`);
  assert.match(read(".gitignore"), new RegExp(`^/${snapshot.replaceAll("-", "\\-")}/$`, "m"));
}

assert.match(read("moon.yml"), /id: 'ai-hero-dev'/);
const tasks = read(".moon/tasks/all.yml");
for (const task of ["audit", "test", "ci"]) {
  assert.match(tasks, new RegExp(`^  ${task}:`, "m"), `missing Moon task: ${task}`);
}
assert.doesNotMatch(tasks, /^  build:/m, "blocked build capability must not masquerade as a runnable task");

const capabilities = JSON.parse(read(".ai/execution/capabilities.json"));
assert.equal(capabilities.schema_version, "1.0");
assert.equal(capabilities.project_id, "ai-hero-dev");
assert.equal(capabilities.capabilities.audit.status, "supported");
assert.equal(capabilities.capabilities.audit.moon_target, "ai-hero-dev:audit");
assert.equal(capabilities.capabilities.test.status, "supported");
assert.equal(capabilities.capabilities.test.moon_target, "ai-hero-dev:test");
assert.equal(capabilities.capabilities.build.status, "blocked");
assert.equal(capabilities.capabilities.build.reason_code, "NO_BUILDABLE_ROOT");
assert.match(capabilities.capabilities.build.remediation, /package manifest/i);

const evidenceSchema = JSON.parse(read(".ai/evidence/dpua-moon-adoption.schema.json"));
assert.equal(evidenceSchema.$schema, "https://json-schema.org/draft/2020-12/schema");
for (const field of ["identity", "capabilities_record", "local", "hosted", "rollback"]) {
  assert.ok(evidenceSchema.required.includes(field), `evidence schema does not require ${field}`);
}

const evidence = JSON.parse(read(".ai/evidence/dpua-moon-adoption.json"));
assert.equal(evidence.schema_version, "1.0");
assert.equal(evidence.goal, 14);
assert.equal(evidence.repository, "r3dlex/ai-hero-dev");
assert.equal(evidence.project_id, "ai-hero-dev");
assert.equal(evidence.capabilities_record, ".ai/execution/capabilities.json");
assert.deepEqual(evidence.guidance.files_read, ["AGENTS.md", "CLAUDE.md"]);
assert.equal(evidence.hosted.host, "github");
assert.deepEqual(evidence.hosted.workflows, {
  pull_request: ".github/workflows/dpua-moon-ci.yml",
  trusted_default_branch: ".github/workflows/dpua-moon-trusted-ci.yml",
});
assert.equal(evidence.local.evidence_state, "complete", "local evidence must be complete");
assert.match(evidence.local.observed_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const expectedCommands = [
  "node tools/ci/verify-dpua-adoption.mjs",
  "node --test tests/dpua-moon-adoption.test.mjs",
  "moon query projects",
  "moon ci",
];
assert.deepEqual(evidence.local.results.map(({ command }) => command), expectedCommands);
for (const result of evidence.local.results) {
  assert.equal(result.conclusion, "success", `local command did not succeed: ${result.command}`);
  assert.ok(typeof result.summary === "string" && result.summary.length > 0, `local command lacks summary: ${result.command}`);
}
assert.equal(evidence.hosted.runner_policy.default, "self-hosted", "self-hosted must remain the default executor");
assert.equal(evidence.hosted.runner_policy.hosted_fallback, true);
assert.equal(evidence.hosted.runner_policy.selection, "hosted-control-plane-before-dispatch");
assert.equal(evidence.hosted.runner_policy.selector_secret, "DPUA_GITHUB_SELECTOR_TOKEN");
assert.equal(evidence.hosted.runner_policy.selector_permission, "administration:read");
assert.equal(evidence.hosted.runner_policy.protected_environment, "dpua-selector");
assert.equal(evidence.hosted.runner_policy.deployment_branch_policy, "default-branch-only");
assert.equal(evidence.hosted.runner_policy.pull_request_executor, "hosted-without-selector-secret");
assert.equal(evidence.hosted.runner_policy.fail_closed_without_runner_readback, true);
assert.equal(evidence.hosted.runner_policy.workload_paths, 1);
if (evidence.hosted.evidence_state === "complete") {
  assert.match(evidence.identity.commit ?? "", /^[a-f0-9]{40}$/, "commit identity is required for hosted completion");
  assert.ok(Number.isInteger(evidence.identity.pull_request.number) && evidence.identity.pull_request.number > 0, "pull request number is required for hosted completion");
  assert.match(evidence.identity.pull_request.url ?? "", /^https:\/\/github\.com\/r3dlex\/ai-hero-dev\/pull\/\d+$/, "pull request URL is required for hosted completion");
  assert.match(evidence.identity.pull_request.head_sha ?? "", /^[a-f0-9]{40}$/, "pull request head SHA is required for hosted completion");
  assert.match(evidence.hosted.run_url ?? "", /^https:\/\/github\.com\/r3dlex\/ai-hero-dev\/actions\/runs\/\d+$/, "hosted run URL is required for hosted completion");
  assert.equal(evidence.hosted.conclusion, "success", "hosted completion must be successful");
  assert.match(evidence.hosted.observed_at ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
} else {
  assert.equal(evidence.hosted.evidence_state, "collect-on-pr");
  assert.equal(evidence.identity.commit, null);
  assert.deepEqual(evidence.identity.pull_request, { number: null, url: null, head_sha: null });
  assert.equal(evidence.hosted.run_url, null);
  assert.equal(evidence.hosted.conclusion, null);
  assert.equal(evidence.hosted.observed_at, null);
}
assert.equal(requireHosted && evidence.hosted.evidence_state !== "complete", false, "hosted evidence is incomplete; fill commit, PR, and run metadata");
const policy = JSON.parse(read(".ai/execution/github-runner-policy.json"));
assert.equal(policy.runner_preference, "self-hosted");
assert.equal(policy.hosted_fallback, true);
assert.deepEqual(policy.self_hosted_labels, ["self-hosted", "linux", "x64"]);
assert.equal(policy.hosted_image, "ubuntu-24.04");
assert.equal(evidence.rollback.strategy, "git-revert-child-pr");
for (const path of [".moon", ".prototools", "moon.yml", ".ai/execution/github-runner-policy.json", ".ai/execution/capabilities.json", "tools/ci/github-executor-selector.mjs"]) {
  assert.ok(evidence.rollback.remove_paths.includes(path), `rollback does not remove ${path}`);
}
for (const path of ["setup.sh", "cohort-003-project", "cohort-003-skill-building", "skills", "ai-hero-cli"]) {
  assert.ok(evidence.rollback.preserve_paths.includes(path), `rollback does not preserve ${path}`);
}

const prWorkflow = read(".github/workflows/dpua-moon-ci.yml");
assert.match(prWorkflow, /^  pull_request:/m);
assert.doesNotMatch(prWorkflow, /^  push:|workflow_dispatch|DPUA_GITHUB_SELECTOR_TOKEN|secrets\.|environment:/m, "PR workload must receive no selector secret or environment");
assert.match(prWorkflow, /^    runs-on: ubuntu-24\.04$/m);
assert.match(prWorkflow, /actions\/checkout@[a-f0-9]{40}/, "PR checkout action must be immutable");
assert.match(prWorkflow, /moonrepo\/setup-toolchain@[a-f0-9]{40}/, "PR toolchain action must be immutable");
assert.match(prWorkflow, /run: moon ci/);

const trustedWorkflow = read(".github/workflows/dpua-moon-trusted-ci.yml");
assert.match(trustedWorkflow, /^  push:\n    branches: \[main\]/m);
assert.doesNotMatch(trustedWorkflow, /pull_request|workflow_dispatch/, "selector workflow must load only from trusted main pushes");
assert.equal((trustedWorkflow.match(/^    runs-on:/gm) ?? []).length, 2, "trusted selector plus exactly one workload job are required");
assert.match(trustedWorkflow, /select:\n[\s\S]*?runs-on: ubuntu-24\.04\n    environment: dpua-selector/, "secret-bearing selector requires protected environment");
assert.match(trustedWorkflow, /DPUA_GITHUB_SELECTOR_TOKEN: \$\{\{ secrets\.DPUA_GITHUB_SELECTOR_TOKEN \}\}/);
assert.match(trustedWorkflow, /moon-ci:\n[\s\S]*?needs: select\n[\s\S]*?runs-on: \$\{\{ fromJSON\(needs\.select\.outputs\.runs_on\) \}\}/);
assert.doesNotMatch(trustedWorkflow.split("\n  moon-ci:")[1], /DPUA_GITHUB_SELECTOR_TOKEN|secrets\./, "selected workload must receive no selector token");
assert.match(trustedWorkflow, /actions\/upload-artifact@[a-f0-9]{40}/, "selector audit upload must be immutable");
assert.doesNotMatch(trustedWorkflow, /\["self-hosted","ubuntu-latest"\]/, "conjunctive hosted/self-hosted labels are invalid");
assert.match(read("AGENTS.md"), /## DPUA Moon Coordination/);
assert.match(read("AGENTS.md"), /moon query projects/);
assert.match(read("AGENTS.md"), /moon ci/);

console.log("PASS ai-hero-dev DPUA Moon adoption contract");
