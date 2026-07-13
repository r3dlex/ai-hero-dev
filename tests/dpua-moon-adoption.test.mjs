import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { chooseExecutor } from "../tools/ci/github-executor-selector.mjs";

const root = new URL("../", import.meta.url).pathname;
const verifier = join(root, "tools/ci/verify-dpua-adoption.mjs");

const verify = (fixture = root) =>
  execFileSync(process.execPath, [verifier, "--root", fixture], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

async function fixture() {
  const target = mkdtempSync(join(tmpdir(), "ai-hero-dpua-"));
  await cp(root, target, {
    recursive: true,
    filter: (source) =>
      !source.includes("/.moon/cache") &&
      !source.includes("/.git/") &&
      !source.endsWith("/.git"),
  });
  return target;
}

test("committed adoption contract validates", () => {
  assert.match(verify(), /PASS ai-hero-dev DPUA Moon adoption contract/);
});

test("Moon workspace contains only the child-owned coordination project", () => {
  const workspace = readFileSync(join(root, ".moon/workspace.yml"), "utf8");
  assert.match(workspace, /ai-hero-dev:\s*'\.'/);
  for (const snapshot of [
    "cohort-003-project",
    "cohort-003-skill-building",
    "skills",
    "ai-hero-cli",
  ]) {
    assert.doesNotMatch(workspace, new RegExp(`${snapshot}:`));
  }
});

test("tracked adoption paths and rollback manifest stay in lockstep", () => {
  const evidence = JSON.parse(
    readFileSync(join(root, ".ai/evidence/dpua-moon-adoption.json"), "utf8"),
  );
  assert.deepEqual(evidence.guidance.files_read, ["AGENTS.md", "CLAUDE.md"]);
  assert.equal(evidence.hosted.host, "github");
  assert.equal(evidence.hosted.runner_policy.default, "self-hosted");
  assert.equal(evidence.hosted.runner_policy.hosted_fallback, true);
  assert.equal(evidence.hosted.runner_policy.selection, "hosted-control-plane-before-dispatch");
  assert.equal(evidence.hosted.runner_policy.selector_permission, "administration:read");
  assert.equal(evidence.local.evidence_state, "complete");
  assert.ok(evidence.local.results.every(({ conclusion }) => conclusion === "success"));
  assert.match(evidence.identity.commit, /^[a-f0-9]{40}$/);
  assert.equal(evidence.identity.pull_request.number, 3);
  assert.match(evidence.identity.pull_request.url, /\/pull\/3$/);
  assert.match(evidence.hosted.run_url, /\/actions\/runs\/\d+$/);
  assert.equal(evidence.hosted.conclusion, "success");
  assert.ok(evidence.rollback.remove_paths.includes(".moon"));
  assert.ok(evidence.rollback.preserve_paths.includes("setup.sh"));
  assert.ok(evidence.rollback.restore_paths.includes(".gitignore"));
  assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /^\.moon\/cache\/$/m);
});

test("hosted completion gate rejects collect-on-pr placeholders", async (t) => {
  const target = await fixture();
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const evidencePath = join(target, ".ai/evidence/dpua-moon-adoption.json");
  const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
  evidence.identity.commit = null;
  evidence.identity.pull_request = { number: null, url: null, head_sha: null };
  evidence.hosted.evidence_state = "collect-on-pr";
  evidence.hosted.run_url = null;
  evidence.hosted.conclusion = null;
  evidence.hosted.observed_at = null;
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  assert.throws(
    () => execFileSync(process.execPath, [verifier, "--root", target, "--require-hosted"], { stdio: "pipe" }),
    /hosted evidence is incomplete/i,
  );
});

test("completed hosted status is invalid without PR and run identity", async (t) => {
  const target = await fixture();
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const evidencePath = join(target, ".ai/evidence/dpua-moon-adoption.json");
  const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
  evidence.hosted.evidence_state = "complete";
  evidence.identity.commit = null;
  evidence.identity.pull_request = { number: null, url: null, head_sha: null };
  evidence.hosted.run_url = null;
  evidence.hosted.conclusion = "success";
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  assert.throws(() => verify(target), /commit identity|pull request|run URL/i);
});

test("verifier rejects an ignored snapshot added to Moon membership", async (t) => {
  const target = await fixture();
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const workspacePath = join(target, ".moon/workspace.yml");
  writeFileSync(
    workspacePath,
    `${readFileSync(workspacePath, "utf8")}  skills: 'skills'\n`,
  );
  assert.throws(() => verify(target), /ignored snapshot/i);
});

test("verifier rejects evidence that weakens self-hosted-first execution", async (t) => {
  const target = await fixture();
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const evidencePath = join(target, ".ai/evidence/dpua-moon-adoption.json");
  const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
  evidence.hosted.runner_policy.default = "hosted";
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  assert.throws(() => verify(target), /self-hosted/i);
});

const policy = {
  runner_preference: "self-hosted",
  hosted_fallback: true,
  self_hosted_labels: ["self-hosted", "linux", "x64"],
  hosted_image: "ubuntu-24.04",
};

test("selector chooses exactly one matching self-hosted executor", () => {
  const decision = chooseExecutor(policy, {
    total_count: 2,
    runners: [
      {
        status: "online",
        busy: false,
        labels: ["self-hosted", "linux", "x64"].map((name) => ({ name })),
      },
      {
        status: "online",
        busy: false,
        labels: ["self-hosted", "windows", "x64"].map((name) => ({ name })),
      },
    ],
  });
  assert.deepEqual(decision.runs_on, ["self-hosted", "linux", "x64"]);
  assert.equal(decision.executor, "self-hosted");
});

test("selector falls back before dispatch and hosted preference bypasses probing", () => {
  const fallback = chooseExecutor(policy, { total_count: 0, runners: [] });
  const preferred = chooseExecutor({ ...policy, runner_preference: "hosted" });
  assert.deepEqual(fallback.runs_on, ["ubuntu-24.04"]);
  assert.equal(fallback.reason, "self-hosted-unavailable");
  assert.deepEqual(preferred.runs_on, ["ubuntu-24.04"]);
  assert.equal(preferred.reason, "hosted-preference");
});

test("selector fails closed on ambiguous probes or disabled fallback", () => {
  assert.throws(() => chooseExecutor(policy), /readback/i);
  assert.throws(
    () => chooseExecutor(policy, { total_count: 1, runners: [{ status: "online", busy: false }] }),
    /malformed runner labels/i,
  );
  assert.throws(
    () => chooseExecutor({ ...policy, hosted_fallback: false }, { total_count: 0, runners: [] }),
    /disabled/i,
  );
});

test("selector CLI emits no decision when required readback authority is absent", (t) => {
  const target = mkdtempSync(join(tmpdir(), "ai-hero-selector-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const decision = join(target, "decision.json");
  const output = join(target, "github-output");
  assert.throws(() =>
    execFileSync(process.execPath, [join(root, "tools/ci/github-executor-selector.mjs")], {
      env: {
        ...process.env,
        DPUA_RUNNER_PREFERENCE: "self-hosted",
        DPUA_GITHUB_SELECTOR_TOKEN: "",
        DPUA_DISPATCH_ID: "test-1",
        DPUA_DECISION_PATH: decision,
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: "r3dlex/ai-hero-dev",
      },
      stdio: "pipe",
    }),
  );
  assert.equal(existsSync(decision), false);
  assert.equal(existsSync(output), false);
});

test("PR workflow is hosted and has no selector token or protected environment", () => {
  const workflow = readFileSync(join(root, ".github/workflows/dpua-moon-ci.yml"), "utf8");
  assert.match(workflow, /^  pull_request:/m);
  assert.doesNotMatch(workflow, /^  push:/m);
  assert.match(workflow, /^    runs-on: ubuntu-24\.04$/m);
  assert.doesNotMatch(workflow, /DPUA_GITHUB_SELECTOR_TOKEN|secrets\.|environment:/);
});

test("secret-bearing selector is isolated to trusted main pushes", () => {
  const workflow = readFileSync(join(root, ".github/workflows/dpua-moon-trusted-ci.yml"), "utf8");
  assert.match(workflow, /^  push:\n    branches: \[main\]/m);
  assert.doesNotMatch(workflow, /pull_request|workflow_dispatch/);
  assert.match(workflow, /select:\n[\s\S]*environment: dpua-selector/);
  assert.match(workflow, /DPUA_GITHUB_SELECTOR_TOKEN: \$\{\{ secrets\.DPUA_GITHUB_SELECTOR_TOKEN \}\}/);
  assert.equal((workflow.match(/^    runs-on:/gm) ?? []).length, 2);
  assert.match(workflow, /moon-ci:\n[\s\S]*needs: select\n[\s\S]*runs-on: \$\{\{ fromJSON\(needs\.select\.outputs\.runs_on\) \}\}/);
});

test("capability record supports audit/test and blocks build with remediation", () => {
  const capabilities = JSON.parse(
    readFileSync(join(root, ".ai/execution/capabilities.json"), "utf8"),
  );
  assert.equal(capabilities.capabilities.audit.status, "supported");
  assert.equal(capabilities.capabilities.test.status, "supported");
  assert.equal(capabilities.capabilities.build.status, "blocked");
  assert.match(capabilities.capabilities.build.remediation, /package manifest/i);
});
