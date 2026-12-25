import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { hash, treeHash } from "../scripts/publication-lib.mjs";
import { REGISTRY_REPOSITORY } from "../scripts/registry-repo.mjs";
import { verifyIndexSignatureFile } from "../scripts/index-signature.mjs";
import { themeEnvelope } from "./theme-fixtures.mjs";
import { gif } from "./gif-fixtures.mjs";

test("theme publication: only theme artifacts change, the action index stays byte-identical, IDs stay unique across kinds", { timeout: 120000 }, t => {
  const root = mkdtempSync(join(tmpdir(), "market-theme-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  const put = (path, value) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), value); };
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  cpSync(resolve("scripts"), join(repo, "scripts"), { recursive: true });
  const icon = readFileSync(resolve("tests/fixtures/icon.png"));
  const manifest = version => Buffer.from(JSON.stringify({ manifest_version: 1, names: { en: "Example" }, summaries: { en: "Example" }, version, license: "MIT" }));

  // 已发布的动作包基线 + 启用主题管线（空的主题状态与已签名的空主题索引）
  const packageID = "alice/example";
  const action = JSON.stringify({ notchany_export: 2, action: { id: "notchany.custom.shell.test", name: "Example", kind: "shell", input_kind: "none", script: "echo original" } });
  const files = { "package.notchany.json": Buffer.from(action), "manifest.json": manifest("1.0.0"), "icon.png": icon };
  for (const [path, bytes] of Object.entries(files)) put(`packages/${packageID}/${path}`, bytes);
  git("init", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com"); git("add", "."); git("commit", "-m", "source");
  const source = git("rev-parse", "HEAD");
  const release = { version: "1.0.0", sha256: hash(action), source_commit: source, merged_at: null, pr: null, contributors: [] };
  for (const [path, bytes] of Object.entries(files)) put(`published/${packageID}/${path}`, bytes);
  put("published/state.json", JSON.stringify({ schema: 1, packages: { [packageID]: { active: true, source_commit: source, tree_hash: treeHash(files), release } }, decisions: [] }));
  put(`history/v1/${packageID}.json`, JSON.stringify({ history_schema: 1, package_id: packageID, releases: [release], contributors: [] }));
  put("published-themes/state.json", JSON.stringify({ schema: 1, packages: {}, decisions: [] }, null, 2) + "\n");
  const signing = { MARKET_INDEX_SIGNING_KEY: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }), MARKET_INDEX_SIGNING_KEY_ID: "market-index-drill" };
  const signedEnv = { ...process.env, ...signing };
  execFileSync(process.execPath, ["scripts/build-index.mjs"], { cwd: repo, env: signedEnv });
  execFileSync(process.execPath, ["scripts/build-theme-index.mjs"], { cwd: repo, env: signedEnv });
  git("add", "."); git("commit", "-m", "published baseline");
  const actionIndexes = ["index/v1/index.json", "index/v2/index.json", "index/v2/index.json.sig"].map(path => readFileSync(join(repo, path), "utf8"));

  // 审过并合入的新主题
  const themeID = "alice/lanterns";
  const theme = JSON.stringify(themeEnvelope(themeID));
  put(`themes/${themeID}/theme.notchany.json`, theme);
  put(`themes/${themeID}/manifest.json`, manifest("1.0.0"));
  put(`themes/${themeID}/icon.png`, icon);
  const preview = gif({ width: 480, height: 270, frames: 2 });
  put(`themes/${themeID}/preview.gif`, preview);
  git("add", "."); git("commit", "-m", "reviewed theme");
  const candidate = git("rev-parse", "HEAD");
  git("init", "--bare", join(root, "origin.git"));
  git("remote", "add", "origin", join(root, "origin.git"));
  git("push", "origin", "main", `${candidate}:refs/pull/42/head`);
  const statePath = join(root, "api-state.json");
  const logPath = join(root, "api-log.jsonl");
  const state = { candidate, head: "", themeID };
  const save = () => writeFileSync(statePath, JSON.stringify(state));
  save();
  const preload = join(root, "fetch.mjs");
  writeFileSync(preload, `
    import {readFileSync,appendFileSync} from "node:fs";
    import {createHmac} from "node:crypto";
    const profile = {id: 100,login:"alice"};
    globalThis.fetch = async (url, options = {}) => {
      const s=JSON.parse(readFileSync(process.env.DRILL_STATE)); const path=new URL(url).pathname;
      const body=options.body ? JSON.parse(options.body) : {};
      appendFileSync(process.env.DRILL_LOG, JSON.stringify({path,body})+"\\n");
      if(path.startsWith("/internal/")) {
        const signature=createHmac("sha256","drill-secret").update(options.headers["X-NotchAny-Timestamp"]+"."+options.body).digest("hex");
        if(signature!==options.headers["X-NotchAny-Signature"]) throw Error("signature");
        const decision={allowed:true,reason:"bound_creator",policy_revision:1,approved_by:[]};
        if(path.endsWith("pr-evaluate")) return Response.json(decision);
        if(path.endsWith("publication-prepare")) return Response.json({decision_id:"00000000-0000-0000-0000-000000000002",decisions:[decision]});
        return Response.json({ok:true});
      }
      if(path.endsWith("/dispatches")) return new Response(null,{status:204});
      if(path.includes("/statuses/")) return Response.json({});
      if(path.endsWith("/merge")) return Response.json({merged:true,sha:s.head});
      const names=["icon.png","manifest.json","preview.gif","theme.notchany.json"];
      const pr=n=>({number:n,state:n===42?"closed":"open",merged_at:n===42?"2026-12-19T00:00:00Z":null,head:{sha:n===42?s.candidate:s.head,ref:n===42?"source":"codex/publish-drill",repo:{full_name:${JSON.stringify(REGISTRY_REPOSITORY)}}},base:{ref:"main",sha:s.candidate,repo:{full_name:${JSON.stringify(REGISTRY_REPOSITORY)}}},user:profile,changed_files:names.length,commits:1,title:"Add lanterns",html_url:"https://github.com/${REGISTRY_REPOSITORY}/pull/"+n});
      if(/\\/commits\\/[^/]+\\/pulls$/.test(path)) return Response.json([pr(42)]);
      if(path.endsWith("/pulls/42/files")) return Response.json(names.map(name=>({filename:"themes/"+s.themeID+"/"+name,status:"added"})));
      if(path.endsWith("/pulls/42/reviews")) return Response.json([]);
      if(path.endsWith("/pulls/42/commits")) return Response.json([{author:profile}]);
      if(path.endsWith("/pulls/42")) return Response.json(pr(42));
      if(path.endsWith("/pulls/99")) return Response.json(pr(99));
      if(path.endsWith("/pulls/100")) return Response.json(pr(100));
      throw Error("Unexpected request "+path);
    };
  `);
  const env = { ...process.env, ...signing, NODE_OPTIONS: `--import=${preload}`, MARKET_API_BASE: "https://market.test", MARKET_INTERNAL_HMAC_SECRET: "drill-secret",
    GITHUB_TOKEN: "drill-token", DRILL_STATE: statePath, DRILL_LOG: logPath, PR_NUMBER: "99", MERGE_PUBLICATION: "1" };
  const run = (file, extra = {}) => spawnSync(process.execPath, [`scripts/${file}`], { cwd: repo, env: { ...env, ...extra }, encoding: "utf8" });

  const published = run("publish-approved.mjs");
  assert.equal(published.status, 0, published.stderr);
  const batch = JSON.parse(readFileSync(join(repo, "publication/last-batch.json"))).payload;
  assert.equal(batch.requests.length, 1);
  assert.equal(batch.requests[0].package_id, themeID);
  assert.equal(batch.requests[0].operation, "create");
  // 只有主题产物变化；动作索引与其签名逐字节不变
  assert.ok(Object.keys(batch.artifacts).length > 0);
  for (const path of Object.keys(batch.artifacts)) assert.match(path, /^(published-themes\/|index\/themes\/v1\/|history\/themes\/v1\/)/);
  assert.deepEqual(["index/v1/index.json", "index/v2/index.json", "index/v2/index.json.sig"].map(path => readFileSync(join(repo, path), "utf8")), actionIndexes);
  const index = JSON.parse(readFileSync(join(repo, "index/themes/v1/index.json")));
  assert.equal(index.kind, "theme");
  assert.equal(index.themes.length, 1);
  const entry = index.themes[0];
  assert.equal(entry.package_id, themeID);
  assert.equal(entry.id, "market.alice.lanterns");
  assert.equal(entry.kind, "theme");
  assert.equal(entry.path, `published-themes/${themeID}/theme.notchany.json`);
  assert.equal(entry.history_path, `history/themes/v1/${themeID}.json`);
  assert.equal(entry.icon_path, `published-themes/${themeID}/icon.png`);
  // 预览动图随整包进入快照，索引紧跟 icon_path 给出 gif_path（合入前的发布校验同样核对它）
  assert.deepEqual(readFileSync(join(repo, `published-themes/${themeID}/preview.gif`)), preview);
  assert.equal(entry.gif_path, `published-themes/${themeID}/preview.gif`);
  assert.equal(entry.sha256, hash(theme));
  assert.equal(entry.has_canvas, false);
  assert.equal(entry.envelope_version, 5);
  assert.equal(entry.emitter_count, 0);
  assert.equal(entry.actor_count, 0);
  verifyIndexSignatureFile(join(repo, "index/themes/v1/index.json"), signing);
  assert.ok(existsSync(join(repo, `history/themes/v1/${themeID}.json`)));
  assert.ok(!existsSync(join(repo, `history/v1/${themeID}.json`)));

  git("switch", "-c", "codex/publish-drill"); git("add", "."); git("commit", "-m", "generated release");
  state.head = git("rev-parse", "HEAD"); save();
  git("push", "origin", `${state.head}:refs/pull/99/head`);
  const validated = run("validate-publication.mjs");
  assert.equal(validated.status, 0, validated.stderr);
  const log = readFileSync(logPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(log.filter(item => item.path.endsWith("/pulls/99/merge")).length, 1);
  assert.ok(log.some(item => item.path.endsWith("/publication-complete")));

  // 包 ID 两类共用：已发布主题的 ID 不能再用作动作包
  git("switch", "main"); git("merge", "--ff-only", "codex/publish-drill"); git("push", "origin", "main");
  put(`packages/${themeID}/package.notchany.json`, action.replace("notchany.custom.shell.test", "notchany.custom.shell.other"));
  put(`packages/${themeID}/manifest.json`, manifest("1.0.0"));
  put(`packages/${themeID}/icon.png`, icon);
  const collision = run("check-pr.mjs", { NODE_OPTIONS: "" });
  assert.notEqual(collision.status, 0);
  assert.match(collision.stderr, /已被托盘主题使用/);
  rmSync(join(repo, `packages/${themeID}`), { recursive: true });

  // 主题索引签名缺失（首次启用、密钥轮换）：仅签名发布只带主题索引的 .sig
  rmSync(join(repo, "index/themes/v1/index.json.sig"));
  git("add", "."); git("commit", "-m", "drop theme signature"); git("push", "origin", "main");
  state.candidate = git("rev-parse", "HEAD"); save();
  const signatureOnly = run("publish-approved.mjs");
  assert.equal(signatureOnly.status, 0, signatureOnly.stderr);
  assert.match(signatureOnly.stdout, /publishing signature only/);
  const signatureBatch = JSON.parse(readFileSync(join(repo, "publication/last-batch.json"))).payload;
  assert.equal(signatureBatch.signature_only, true);
  assert.deepEqual(Object.keys(signatureBatch.artifacts), ["index/themes/v1/index.json.sig"]);
  git("switch", "-c", "codex/publish-signature"); git("add", "."); git("commit", "-m", "generated signature");
  state.head = git("rev-parse", "HEAD"); save();
  git("push", "origin", `${state.head}:refs/pull/100/head`);
  const signatureValidated = run("validate-publication.mjs", { PR_NUMBER: "100" });
  assert.equal(signatureValidated.status, 0, signatureValidated.stderr);
});
