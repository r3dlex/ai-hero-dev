#!/usr/bin/env node
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function validatePolicy(policy) {
  assert.equal(policy.schema_version ?? "1.0", "1.0", "unsupported selector policy");
  assert.ok(["self-hosted", "hosted"].includes(policy.runner_preference), "invalid runner preference");
  assert.equal(typeof policy.hosted_fallback, "boolean", "hosted fallback must be boolean");
  assert.ok(Array.isArray(policy.self_hosted_labels) && policy.self_hosted_labels[0] === "self-hosted", "self-hosted labels must start with self-hosted");
  assert.ok(policy.self_hosted_labels.every((label) => typeof label === "string" && label.length > 0), "invalid self-hosted label");
  assert.match(policy.hosted_image, /^ubuntu-[0-9]{2}\.04$/, "hosted image must be exactly versioned");
}

export function chooseExecutor(policy, readback) {
  validatePolicy(policy);
  if (policy.runner_preference === "hosted") {
    return { executor: "hosted", runs_on: [policy.hosted_image], reason: "hosted-preference" };
  }
  assert.ok(readback && Array.isArray(readback.runners) && Number.isInteger(readback.total_count), "self-hosted runner readback is required");
  assert.equal(readback.total_count, readback.runners.length, "self-hosted runner readback is incomplete");
  for (const runner of readback.runners) {
    assert.ok(["online", "offline"].includes(runner.status), "malformed runner status");
    assert.equal(typeof runner.busy, "boolean", "malformed runner busy state");
    assert.ok(Array.isArray(runner.labels) && runner.labels.every(({ name }) => typeof name === "string" && name.length > 0), "malformed runner labels");
  }
  const required = new Set(policy.self_hosted_labels.map((label) => label.toLowerCase()));
  const available = readback.runners.some((runner) => {
    const labels = new Set((runner.labels ?? []).map(({ name }) => String(name).toLowerCase()));
    return runner.status === "online" && runner.busy === false && [...required].every((label) => labels.has(label));
  });
  if (available) {
    return { executor: "self-hosted", runs_on: policy.self_hosted_labels, reason: "available-capacity" };
  }
  assert.equal(policy.hosted_fallback, true, "hosted fallback is disabled");
  return { executor: "hosted", runs_on: [policy.hosted_image], reason: "self-hosted-unavailable" };
}

async function readRepositoryRunners(repository, token, apiUrl) {
  assert.match(repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "invalid GitHub repository");
  assert.ok(token, "DPUA_GITHUB_SELECTOR_TOKEN is required for fail-closed runner readback");
  const runners = [];
  let total;
  for (let page = 1; page <= 100; page += 1) {
    const response = await fetch(`${apiUrl}/repos/${repository}/actions/runners?per_page=100&page=${page}`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "ai-hero-dpua-selector/1.0",
      },
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.ok, true, `runner readback failed with HTTP ${response.status}`);
    const body = await response.json();
    assert.ok(Number.isInteger(body.total_count) && Array.isArray(body.runners), "malformed runner readback");
    total ??= body.total_count;
    assert.equal(body.total_count, total, "runner count changed during selector readback");
    runners.push(...body.runners);
    if (runners.length >= total) break;
  }
  assert.equal(runners.length, total, "runner readback exceeded pagination bound");
  return { total_count: total, runners };
}

function writeDecision(path, decision) {
  const target = resolve(path);
  const temporary = `${target}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(decision, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, target);
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const policy = JSON.parse(readFileSync(resolve(root, ".ai/execution/github-runner-policy.json"), "utf8"));
  if (process.env.DPUA_RUNNER_PREFERENCE) policy.runner_preference = process.env.DPUA_RUNNER_PREFERENCE;
  const readback = policy.runner_preference === "hosted"
    ? undefined
    : await readRepositoryRunners(
        process.env.GITHUB_REPOSITORY ?? "",
        process.env.DPUA_GITHUB_SELECTOR_TOKEN ?? "",
        process.env.GITHUB_API_URL ?? "https://api.github.com",
      );
  const selected = chooseExecutor(policy, readback);
  const decision = {
    schema_version: "1.0",
    dispatch_id: process.env.DPUA_DISPATCH_ID,
    ...selected,
  };
  assert.match(decision.dispatch_id ?? "", /^[A-Za-z0-9_.-]+$/, "invalid dispatch id");
  const decisionPath = process.env.DPUA_DECISION_PATH;
  const outputPath = process.env.GITHUB_OUTPUT;
  assert.ok(decisionPath && outputPath, "decision and GitHub output paths are required");
  writeDecision(decisionPath, decision);
  appendFileSync(outputPath, `executor=${decision.executor}\nruns_on=${JSON.stringify(decision.runs_on)}\ndispatch_id=${decision.dispatch_id}\n`);
  console.log(JSON.stringify(decision));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`dpua-selector: ${error.message}`);
    process.exitCode = 2;
  });
}
