import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { REGISTRY_REPOSITORY } from "../scripts/registry-repo.mjs";

const decisionID = "00000000-0000-0000-0000-000000000001";
const branch = `codex/publish-${decisionID}`;

/** 在临时仓库里跑一遍 open-publication-pr.mjs：GitHub API 用假数据，推送到本地裸仓库。 */
function openPublication(t, { closeStatus = 200 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "market-open-publication-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo"), origin = join(root, "origin.git"), log = join(root, "log.jsonl"), preload = join(root, "fetch.mjs");
  mkdirSync(join(repo, "publication"), { recursive: true });
  cpSync(resolve("scripts"), join(repo, "scripts"), { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  git("add", "."); git("commit", "-m", "baseline");
  git("init", "--bare", origin); git("remote", "add", "origin", origin);
  writeFileSync(join(repo, "publication/last-batch.json"), JSON.stringify({ payload: { decision_id: decisionID, candidate_commit: "a".repeat(40), requests: [{}] } }));
  writeFileSync(preload, `
    import {appendFileSync} from "node:fs";
    const pull = (number, ref, full_name) => ({number, head: {ref, repo: {full_name}}});
    globalThis.fetch = async (url, options = {}) => {
      const {pathname} = new URL(url), method = options.method || "GET", path = pathname.replace("/repos/${REGISTRY_REPOSITORY}", "");
      appendFileSync(process.env.DRILL_LOG, JSON.stringify({method, path, body: options.body && JSON.parse(options.body)}) + "\\n");
      if (method === "POST" && path === "/pulls") return Response.json({number: 7, html_url: "https://github.com/pull/7"});
      if (method === "POST" && path.endsWith("/dispatches")) return new Response(null, {status: 204});
      if (method === "GET" && path === "/pulls") return Response.json([pull(7, "${branch}", "${REGISTRY_REPOSITORY}"),
        pull(5, "codex/publish-old", "${REGISTRY_REPOSITORY}"), pull(4, "add-theme-x", "${REGISTRY_REPOSITORY}"), pull(3, "codex/publish-fork", "alice/notchany-registry")]);
      if (method === "PATCH") return Response.json({}, {status: ${closeStatus}});
      throw Error("Unexpected request " + method + " " + path);
    };
  `);
  const result = spawnSync(process.execPath, ["scripts/open-publication-pr.mjs"], { cwd: repo, encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: `--import=${preload}`, GITHUB_TOKEN: "drill-token", DRILL_LOG: log } });
  return { result, requests: readFileSync(log, "utf8").trim().split("\n").map(JSON.parse), pushed: git("ls-remote", "--heads", "origin") };
}

test("opening a publication PR dispatches its check, then closes only the stale generated PRs it supersedes", t => {
  const { result, requests, pushed } = openPublication(t);
  assert.equal(result.status, 0, result.stderr);
  assert.match(pushed, new RegExp(`refs/heads/${branch}$`));
  assert.deepEqual(requests.filter(request => request.method !== "GET").map(({ method, path, body }) => [method, path, body.inputs || body.state]), [
    ["POST", "/pulls", undefined],
    ["POST", "/actions/workflows/validate-publication.yml/dispatches", { pr_number: "7" }],
    ["PATCH", "/pulls/5", "closed"],
  ]);
});

test("failing to close a stale publication PR only warns", t => {
  const { result } = openPublication(t, { closeStatus: 500 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /::warning::未能关闭被取代的发布 PR（GitHub 500: \/pulls\/5）/);
});
