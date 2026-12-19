#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { git, tree, treeHash, hash, writeTree, readState, pendingPackages } from "./publication-lib.mjs";
import { pages, pullRequest } from "./github-pr.mjs";
import { signedMarketPost } from "./market-client.mjs";
import { snapshotGitHubUser, versionContributors } from "./history-lib.mjs";
import { sealBatch, artifactChanges } from "./publication-batch.mjs";
import { verifyIndexSignatureFile, writeIndexSignature } from "./index-signature.mjs";
import { KINDS, enabledKinds } from "./kinds.mjs";

// 动作包（packages/ → published/）与托盘主题（themes/ → published-themes/）同一批发布：各自的快照、状态、
// 索引与历史互不相交；只重建有发布变化的那一类索引（generated_at 取 HEAD 时间，重建会改动字节并让签名失效）。
const commit = git("rev-parse","HEAD").toString().trim();
const kinds = enabledKinds();
const states = new Map(kinds.map(kind => [kind, readState(process.cwd(), kind)]));
const candidates = new Map();
for (const kind of kinds) {
  const ids = new Set(git("ls-tree","-r","--name-only",commit,"--",kind.candidates).toString().split("\n").filter(Boolean).map(p => p.split("/").slice(1,3).join("/")));
  const trees = Object.fromEntries([...ids].map(id => [id,tree(commit,`${kind.candidates}/${id}`)]));
  candidates.set(kind, { trees, pending: pendingPackages(trees,states.get(kind)) });
}
const pending = kinds.flatMap(kind => candidates.get(kind).pending.map(id => ({ kind, id })));
// 没有待发布的包时，只要线上某份签名索引的签名缺失或已失效（首次启用签名或主题索引、密钥轮换），就走「仅签名」发布：
// 快照、索引、历史全部不变，批次只带 .sig，不经 Market 授权（没有包要授权），合入前仍验签。
const staleSignatures = kinds.filter(kind => !indexSignatureCurrent(kind.signedIndex));
const signatureOnly = !pending.length;
if (signatureOnly && (!process.env.MARKET_INDEX_SIGNING_KEY || !staleSignatures.length)) { console.log("No unpublished changes"); process.exit(0); }
if (signatureOnly) console.log("Index signature missing or stale; publishing signature only");
const snapshots = [];
for (const { kind, id } of pending) {
  const changedCommit = git("log","-1","--format=%H",commit,"--",`${kind.candidates}/${id}`).toString().trim();
  const pulls = await pages(`/commits/${changedCommit}/pulls`);
  const merged = pulls.filter(pr => pr.merged_at && pr.base.ref === "main");
  if (merged.length !== 1) throw new Error(`Cannot identify a single merged PR for ${id}`);
  const snapshot = await pullRequest(merged[0].number);
  if (!snapshot.pr.merged_at || snapshot.evaluation.package_id !== id || snapshot.kind !== kind.kind) throw new Error("Merged PR mismatch");
  // 必须与获审 head 整包一致；合并冲突产生的新内容须重新走 PR。
  git("fetch","origin",`pull/${snapshot.pr.number}/head`);
  const trees = candidates.get(kind).trees;
  if (treeHash(tree(snapshot.pr.head.sha,`${kind.candidates}/${id}`)) !== treeHash(trees[id] || {})) throw new Error(`Candidate differs from reviewed head: ${id}`);
  const state = states.get(kind);
  snapshot.evaluation.operation = Object.keys(trees[id] || {}).length ? state.packages[id] ? "update" : "create" : "unlist";
  const decision = await signedMarketPost("/internal/market/pr-evaluate",snapshot.evaluation);
  if (!decision.allowed) throw new Error(`Publication rejected: ${id}: ${decision.reason}`);
  snapshots.push({ snapshot, kind });
}
const changedKinds = new Set(snapshots.map(item => item.kind));
const staging = mkdtempSync(join(tmpdir(),"notchany-release-"));
try {
  // 先验证整个候选树与已保留身份；执行的是当前可信脚本，候选文件仅作为数据。
  execFileSync(process.execPath,[resolve("scripts/check-pr.mjs")], { stdio: "inherit", env: { ...process.env, SKIP_MARKET_AUTH: "1" } });
  for (const kind of changedKinds) {
    const state = states.get(kind);
    for (const id of Object.keys(state.packages)) if (state.packages[id].active) {
      const files = tree(commit,`${kind.published}/${id}`);
      if (treeHash(files) !== state.packages[id].tree_hash) throw new Error(`Published snapshot modified: ${id}`);
      writeTree(join(staging,kind.published,id),files);
    }
  }
  const now = git("show","-s","--format=%cI",commit).toString().trim();
  for (const { snapshot, kind } of snapshots) {
    const state = states.get(kind);
    const id = snapshot.evaluation.package_id;
    const files = candidates.get(kind).trees[id] || {};
    rmSync(join(staging,kind.published,id), { recursive: true, force: true });
    if (!Object.keys(files).length) { state.packages[id].active = false; continue; }
    const manifest = JSON.parse(files["manifest.json"]);
    const old = state.packages[id]?.release;
    if (old && compareVersion(manifest.version,old.version) <= 0) throw new Error(`Version must exceed published ${old.version}: ${id}`);
    writeTree(join(staging,kind.published,id),files);
    const author = snapshotGitHubUser(snapshot.pr.user);
    const commits = await pages(`/pulls/${snapshot.pr.number}/commits`);
    if (commits.length !== snapshot.pr.commits) throw new Error("Incomplete PR contributor evidence");
    state.packages[id] = { active: true, tree_hash: treeHash(files), source_commit: commit,
      first_published_at: state.packages[id]?.first_published_at || old?.published_at || now, release: {
      version: manifest.version, sha256: hash(files[kind.file]), source_commit: commit, merged_at: snapshot.pr.merged_at,
      published_at: now, derived_from: manifest.derived_from,
      pr: { number: snapshot.pr.number, url: snapshot.pr.html_url, title: snapshot.pr.title, body: snapshot.pr.body || "", author },
      contributors: versionContributors(snapshot.pr.user, commits),
    } };
  }
  // 完成产物准备后再读 Review 与当前角色，事务修订号比较是本批授权生效时点。
  const requests = [];
  for (const { snapshot: old } of snapshots) {
    const fresh = await pullRequest(old.pr.number);
    if (fresh.pr.head.sha !== old.pr.head.sha) throw new Error("Reviewed head changed");
    fresh.evaluation.operation = old.evaluation.operation;
    requests.push(fresh.evaluation);
  }
  let decisionID;
  if (signatureOnly) {
    decisionID = crypto.randomUUID();
  } else {
    const prepared = await signedMarketPost("/internal/market/publication-prepare", { candidate_commit: commit, requests });
    prepared.decisions.forEach((decision,i) => {
      const state = states.get(snapshots[i].kind);
      if (state.packages[requests[i].package_id].active) state.packages[requests[i].package_id].release.approved_by = decision.approved_by;
    });
    for (const kind of changedKinds) states.get(kind).decisions.push({ id: prepared.decision_id, candidate_commit: commit });
    decisionID = prepared.decision_id;
  }
  // 仅修改本地生成目录；workflow 以一次提交公开，推送竞争直接失败。
  for (const kind of changedKinds) {
    mkdirSync(join(staging,kind.published),{ recursive: true });
    writeFileSync(join(staging,kind.published,"state.json"),JSON.stringify(states.get(kind),null,2)+"\n");
    rmSync(kind.published, { recursive: true, force: true });
    execFileSync("cp",["-R",join(staging,kind.published),kind.published]);
  }
  if (changedKinds.has(KINDS.package)) execFileSync(process.execPath,[resolve("scripts/build-index.mjs")],{ stdio: "inherit" });
  if (changedKinds.has(KINDS.theme) || (kinds.includes(KINDS.theme) && !existsSync(KINDS.theme.signedIndex))) {
    execFileSync(process.execPath,[resolve("scripts/build-theme-index.mjs")],{ stdio: "inherit" });
  }
  if (changedKinds.size) {
    execFileSync(process.execPath,[resolve("scripts/build-history.mjs"),...[...changedKinds].flatMap(kind => ["--kind",kind.kind])],{ stdio: "inherit" });
  }
  // 没重建的索引只补签名（不重建：generated_at 取 HEAD 时间，重建会连带改动字节）；有密钥才签，免得本地无钥运行删掉线上签名。
  if (process.env.MARKET_INDEX_SIGNING_KEY) {
    for (const kind of kinds) if (!indexSignatureCurrent(kind.signedIndex)) writeIndexSignature(resolve(kind.signedIndex));
  }
  const artifacts = artifactChanges(commit);
  const signatureFiles = kinds.map(kind => `${kind.signedIndex}.sig`);
  if (signatureOnly && (!Object.keys(artifacts).length || Object.keys(artifacts).some(path => !signatureFiles.includes(path)))) {
    throw new Error(`Signature-only publication must not change other artifacts: ${Object.keys(artifacts).join(", ")}`);
  }
  const batch = sealBatch({ schema: 1, candidate_commit: commit, decision_id: decisionID, ...(signatureOnly && { signature_only: true }),
    requests, artifacts }, process.env.MARKET_INTERNAL_HMAC_SECRET);
  mkdirSync("publication", { recursive: true });
  writeFileSync("publication/last-batch.json", JSON.stringify(batch, null, 2) + "\n");
} finally { rmSync(staging,{ recursive: true, force: true }); }

function indexSignatureCurrent(path) {
  try { verifyIndexSignatureFile(path); return true; } catch { return false; }
}

function compareVersion(a,b) {
  for (let i=0;i<3;i++) { const diff = BigInt(a.split(".")[i])-BigInt(b.split(".")[i]); if (diff) return diff > 0n ? 1 : -1; }
  return 0;
}
