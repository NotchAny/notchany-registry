#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { github, pages } from "./github-pr.mjs";
import { themeSeedProblem } from "./kinds.mjs";

const number = Number(process.env.PR_NUMBER);
if (!Number.isSafeInteger(number) || number <= 0) throw new Error("Invalid PR number");
const pr = await github(`/pulls/${number}`);
const files = await pages(`/pulls/${number}/files`);
if (files.length !== pr.changed_files || pr.base.ref !== "main") throw new Error("Incomplete or invalid PR");
if (pr.head.repo?.full_name === pr.base.repo.full_name && pr.head.ref.startsWith("codex/publish-")) {
  execFileSync(process.execPath, [resolve("scripts/validate-publication.mjs")], { stdio: "inherit" });
} else if (files.some(file => /^(packages|themes)\//.test(file.filename) || /^(packages|themes)\//.test(file.previous_filename || ""))) {
  execFileSync(process.execPath, [resolve("scripts/validate-reviewed-pr.mjs")], { stdio: "inherit" });
} else {
  // 仓库维护必须由当前管理员提交，且不可混入包或生成产物；不执行 PR 脚本。
  // 唯一例外：启用主题管线时新增两份内容恒定的空种子（main 上尚不存在），逐字节核对 PR head 的内容。
  const protectedPath = path => /^(published|published-themes|publication|index|history)\//.test(path || "");
  const permission = await github(`/collaborators/${encodeURIComponent(pr.user.login)}/permission`);
  let allowed = permission.permission === "admin";
  for (const file of files) {
    if (!allowed) break;
    if (!protectedPath(file.filename) && !protectedPath(file.previous_filename)) continue;
    if (file.status !== "added" || file.previous_filename) { allowed = false; break; }
    const onMain = await github(`/contents/${file.filename}?ref=${pr.base.sha}`).then(() => true, () => false);
    const head = await github(`/contents/${file.filename}?ref=${pr.head.sha}`);
    const text = head?.encoding === "base64" ? Buffer.from(head.content, "base64").toString("utf8") : null;
    if (onMain || text === null || themeSeedProblem(file.filename, text) !== null) allowed = false;
  }
  await github(`/statuses/${pr.head.sha}`, { method: "POST", body: JSON.stringify({ context: "market/content-and-permission",
    state: allowed ? "success" : "failure", description: allowed ? "仓库维护范围与管理员身份校验通过" : "仓库维护不能修改发布快照，且需要管理员身份" }) });
  if (!allowed) throw new Error("Registry maintenance permission or scope denied");
}
