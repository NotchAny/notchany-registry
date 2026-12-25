import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { hash, treeHash } from "../scripts/publication-lib.mjs";
import { REGISTRY_REPOSITORY } from "../scripts/registry-repo.mjs";
import { gif } from "./gif-fixtures.mjs";

test("publication rehearsal: rejection preserves baseline, revoked review blocks merge, retry publishes the exact batch", { timeout: 120000 }, t => {
  const root = mkdtempSync(join(tmpdir(), "market-release-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  const put = (path, value) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), value); };
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  cpSync(resolve("scripts"), join(repo, "scripts"), { recursive: true });
  const packageID = "alice/example";
  const action = JSON.stringify({ notchany_export: 2, action: { id: "notchany.custom.shell.test", name: "Example", kind: "shell", input_kind: "none", script: "echo original" } });
  const files = { "package.notchany.json": Buffer.from(action), "manifest.json": Buffer.from(JSON.stringify({ manifest_version: 1, names: { en: "Example" }, summaries: { en: "Example" }, version: "1.0.0", license: "MIT" })),
    "icon.png": readFileSync(resolve("tests/fixtures/icon.png")), "preview.gif": gif({ frames: 2 }) };
  for (const [path, bytes] of Object.entries(files)) put(`packages/${packageID}/${path}`, bytes);
  git("init", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com"); git("add", "."); git("commit", "-m", "source");
  const source = git("rev-parse", "HEAD");
  const release = { version: "1.0.0", sha256: hash(action), source_commit: source, merged_at: null, pr: null, contributors: [] };
  for (const [path, bytes] of Object.entries(files)) put(`published/${packageID}/${path}`, bytes);
  put("published/state.json", JSON.stringify({ schema: 1, packages: { [packageID]: { active: true, source_commit: source, tree_hash: treeHash(files), release } }, decisions: [] }));
  put(`history/v1/${packageID}.json`, JSON.stringify({ history_schema: 1, package_id: packageID, releases: [release], contributors: [] }));
  execFileSync(process.execPath, ["scripts/build-index.mjs"], { cwd: repo });
  git("add", "."); git("commit", "-m", "published baseline");
  const oldIndex = readFileSync(join(repo, "index/v1/index.json"), "utf8");
  assert.equal(JSON.parse(oldIndex).packages[0].gif_path, `published/${packageID}/preview.gif`);
  // 新版本不再带预览动图
  put(`packages/${packageID}/package.notchany.json`, action.replace("echo original", "echo updated"));
  put(`packages/${packageID}/manifest.json`, files["manifest.json"].toString().replace("1.0.0", "1.1.0"));
  rmSync(join(repo, `packages/${packageID}/preview.gif`));
  git("add", "."); git("commit", "-m", "reviewed update");
  const candidate = git("rev-parse", "HEAD");
  git("init", "--bare", join(root, "origin.git"));
  git("remote", "add", "origin", join(root, "origin.git"));
  git("push", "origin", "main", `${candidate}:refs/pull/42/head`);
  const statePath = join(root, "api-state.json");
  const logPath = join(root, "api-log.jsonl");
  const state = { candidate, head: "", revoked: true, packageID };
  const save = () => writeFileSync(statePath, JSON.stringify(state));
  save();
  const preload = join(root, "fetch.mjs");
  writeFileSync(preload, `
    import {readFileSync,appendFileSync} from "node:fs";
    import {createHmac} from "node:crypto";
    const profile = {id: 100,login:"alice"};
    let lookups = 0;
    globalThis.fetch = async (url, options = {}) => {
      const s=JSON.parse(readFileSync(process.env.DRILL_STATE)); const path=new URL(url).pathname;
      const body=options.body ? JSON.parse(options.body) : {};
      appendFileSync(process.env.DRILL_LOG, JSON.stringify({path,body,auth:options.headers?.Authorization})+"\\n");
      if(path.startsWith("/internal/")) {
        const signature=createHmac("sha256","drill-secret").update(options.headers["X-NotchAny-Timestamp"]+"."+options.body).digest("hex");
        if(signature!==options.headers["X-NotchAny-Signature"]) throw Error("signature");
        const decision={allowed:!s.revoked,reason:s.revoked?"review_required":"reviewed_contribution",policy_revision:1,approved_by:[{github_user_id:"100",review_id:"10"}]};
        if(path.endsWith("pr-evaluate")) return Response.json(decision);
        if(s.revoked) return Response.json({code:"market_forbidden"},{status:403});
        if(path.endsWith("publication-prepare")) return Response.json({decision_id:"00000000-0000-0000-0000-000000000001",decisions:[decision]});
        return Response.json({ok:true});
      }
      if(path.includes("/notchany-site/")) return new Response(null,{status:s.siteDispatchStatus});
      if(path.endsWith("/dispatches")) return new Response(null,{status:204});
      if(path.includes("/statuses/")) return Response.json({});
      if(path.endsWith("/merge")) return Response.json({merged:true,sha:s.head});
      const pr=n=>({number:n,state:n===42?"closed":"open",merged_at:n===42?"2026-09-13T00:00:00Z":null,head:{sha:n===42?s.candidate:s.head,ref:n===42?"source":"codex/publish-drill",repo:{full_name:${JSON.stringify(REGISTRY_REPOSITORY)}}},base:{ref:"main",sha:s.candidate,repo:{full_name:${JSON.stringify(REGISTRY_REPOSITORY)}}},user:{id:101,login:"contributor"},changed_files:3,commits:1,title:"Update",html_url:"https://github.com/${REGISTRY_REPOSITORY}/pull/"+n});
      if(/\\/commits\\/[^/]+\\/pulls$/.test(path)) return Response.json(s.associationLag && lookups++ === 0 ? [] : [pr(42)]);
      if(path.endsWith("/pulls/42/files")) return Response.json([...["manifest.json","package.notchany.json"].map(name=>({filename:"packages/"+s.packageID+"/"+name,status:"modified"})),{filename:"packages/"+s.packageID+"/preview.gif",status:"removed"}]);
      if(path.endsWith("/pulls/42/reviews")) return Response.json(s.revoked?[]:[{id:10,user:profile,commit_id:s.candidate,state:"APPROVED",submitted_at:"2026-09-13T00:00:00Z"}]);
      if(path.endsWith("/pulls/42/commits")) return Response.json([{author:profile}]);
      if(path.endsWith("/pulls/42")) return Response.json(pr(42));
      if(path.endsWith("/pulls/99")) return Response.json(pr(99));
      if(path.endsWith("/pulls/100")) return Response.json(pr(100));
      throw Error("Unexpected request "+path);
    };
  `);
  const env = { ...process.env, NODE_OPTIONS: `--import=${preload}`, MARKET_API_BASE: "https://market.test", MARKET_INTERNAL_HMAC_SECRET: "drill-secret",
    GITHUB_TOKEN: "drill-token", DRILL_STATE: statePath, DRILL_LOG: logPath, PR_NUMBER: "99", MERGE_PUBLICATION: "1",
    MARKET_INDEX_SIGNING_KEY: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }), MARKET_INDEX_SIGNING_KEY_ID: "market-index-drill" };
  const run = file => spawnSync(process.execPath, [`scripts/${file}`], { cwd: repo, env, encoding: "utf8" });
  assert.notEqual(run("publish-approved.mjs").status, 0);
  assert.equal(readFileSync(join(repo, "index/v1/index.json"), "utf8"), oldIndex);
  assert.equal(existsSync(join(repo, "publication/last-batch.json")), false);
  // 刚合并时 GitHub 还没建好「提交 → PR」的关联：第一次查空，等一会儿重查后照常发布。
  state.revoked = false; state.associationLag = true; save();
  const published = run("publish-approved.mjs");
  assert.equal(published.status, 0, published.stderr);
  assert.match(published.stdout, /No merged PR associated with .* yet; retrying in 2s/);
  state.associationLag = false; save();
  git("switch", "-c", "codex/publish-drill"); git("add", "."); git("commit", "-m", "generated release");
  state.head = git("rev-parse", "HEAD"); save();
  git("push", "origin", `${state.head}:refs/pull/99/head`);
  state.revoked = true; save();
  assert.notEqual(run("validate-publication.mjs").status, 0);
  assert.ok(!readFileSync(logPath, "utf8").includes(`"path":"/repos/${REGISTRY_REPOSITORY}/pulls/99/merge"`));
  state.revoked = false; state.siteDispatchStatus = 403; save();
  env.SITE_DEPLOY_TOKEN = "site-token";
  const retry = run("validate-publication.mjs");
  // 官网调度失败不得让已合入的发布报失败。
  assert.equal(retry.status, 0, retry.stderr);
  assert.match(retry.stderr, /官网部署调度失败（GitHub 403）/);
  const log = readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(log.filter(entry => entry.path.endsWith("/merge")).length, 1);
  assert.ok(log.some(entry => entry.path.endsWith("/publication-complete")));
  assert.ok(log.some(entry => entry.path === `/repos/${REGISTRY_REPOSITORY}/pulls/99/merge`));
  assert.ok(!log.some(entry => entry.path.endsWith("/deploy-pages.yml/dispatches")));
  assert.ok(!log.some(entry => entry.path.includes("deploy-store")));
  const siteDispatch = log.filter(entry => entry.path.includes("/notchany-site/"));
  assert.deepEqual(siteDispatch, [{ path: "/repos/NotchAny/notchany-site/actions/workflows/deploy.yml/dispatches", body: { ref: "main" }, auth: "Bearer site-token" }]);
  const index = JSON.parse(readFileSync(join(repo, "index/v1/index.json")));
  assert.equal(index.packages[0].version, "1.1.0");
  assert.equal(index.packages[0].path, "published/alice/example/package.notchany.json");
  // 与截图一样整包替换：新版本不带 preview.gif，快照里随之移除，索引也不再给出 gif_path
  assert.equal(existsSync(join(repo, `published/${packageID}/preview.gif`)), false);
  assert.equal("gif_path" in index.packages[0], false);
  // 发布快照必须带上 v2 签名，否则镜像分发会整体退回 raw。
  assert.ok(existsSync(join(repo, "index/v2/index.json.sig")));

  // 仅签名发布：签名有效时无事可做；签名缺失时只带 .sig 发一批，不经 Market 授权，合入后不调度对账与官网。
  git("switch", "main"); git("merge", "--ff-only", "codex/publish-drill"); git("push", "origin", "main");
  assert.match(run("publish-approved.mjs").stdout, /No unpublished changes/);
  rmSync(join(repo, "index/v2/index.json.sig"));
  git("add", "."); git("commit", "-m", "drop signature"); git("push", "origin", "main");
  state.candidate = git("rev-parse", "HEAD"); save();
  const internalCalls = () => readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse).filter(entry => entry.path.startsWith("/internal/")).length;
  const internalBefore = internalCalls();
  const signatureOnly = run("publish-approved.mjs");
  assert.equal(signatureOnly.status, 0, signatureOnly.stderr);
  assert.match(signatureOnly.stdout, /publishing signature only/);
  const batch = JSON.parse(readFileSync(join(repo, "publication/last-batch.json"))).payload;
  assert.equal(batch.signature_only, true);
  assert.deepEqual(batch.requests, []);
  assert.deepEqual(Object.keys(batch.artifacts), ["index/v2/index.json.sig"]);
  assert.equal(internalCalls(), internalBefore);
  git("switch", "-c", "codex/publish-signature"); git("add", "."); git("commit", "-m", "generated signature");
  state.head = git("rev-parse", "HEAD"); save();
  git("push", "origin", `${state.head}:refs/pull/100/head`);
  const validated = spawnSync(process.execPath, ["scripts/validate-publication.mjs"], { cwd: repo, env: { ...env, PR_NUMBER: "100" }, encoding: "utf8" });
  assert.equal(validated.status, 0, validated.stderr);
  assert.equal(internalCalls(), internalBefore);
  const tail = readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(tail.filter(entry => entry.path.endsWith("/pulls/100/merge")).length, 1);
  assert.equal(tail.filter(entry => entry.path.includes("/notchany-site/")).length, 1);
  assert.equal(tail.filter(entry => entry.path.endsWith("/reconcile-market.yml/dispatches")).length, 1);
});
