import { existsSync } from "node:fs";
import { classifyPackagePullRequest } from "./pr-policy-lib.mjs";
import { join } from "node:path";
import { REGISTRY_REPOSITORY } from "./registry-repo.mjs";

export async function github(path, options = {}) {
  const repo = process.env.GITHUB_REPOSITORY || REGISTRY_REPOSITORY;
  if (repo !== REGISTRY_REPOSITORY) throw new Error("Registry repository mismatch");
  const response = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...options,
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub ${response.status}: ${path}`);
  return response.status === 204 ? null : response.json();
}

export async function pages(path) {
  const items = [];
  for (let page = 1; page <= 100; page++) {
    const batch = await github(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error("Invalid paginated response");
    items.push(...batch);
    if (batch.length < 100) return items;
  }
  throw new Error("Pagination limit reached; refusing incomplete evidence");
}

// 合并后 GitHub 要过一会儿才建好「提交 → PR」的关联，发布流程合并后十几秒就来查，偶尔会查空（#131 因此漏发）。
// 合计等约两分钟；再查不到就交给 publish-index.yml 的定时补发。
const ASSOCIATION_RETRY_DELAYS_MS = [2, 5, 10, 20, 30, 60].map(seconds => seconds * 1000);

/** 合入 main 的那个 PR；查空会等一会儿重查，仍查不到或对应多个 PR 时返回 null。 */
export async function mergedPullRequestForCommit(commit, {
  load = pages,
  delays = ASSOCIATION_RETRY_DELAYS_MS,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  for (let attempt = 0; ; attempt++) {
    const merged = (await load(`/commits/${commit}/pulls`)).filter(pr => pr.merged_at && pr.base.ref === "main");
    if (merged.length) return merged.length === 1 ? merged[0] : null;
    if (attempt >= delays.length) return null;
    console.log(`No merged PR associated with ${commit} yet; retrying in ${delays[attempt] / 1000}s`);
    await wait(delays[attempt]);
  }
}

/** 还开着的其他发布 PR：新一批总是包含全部待发布内容，旧的已被取代，留着只会让定时重验一直失败。 */
export function supersededPublicationPulls(pulls, currentNumber) {
  return pulls.filter(pr => pr.number !== currentNumber
    && pr.head.repo?.full_name === REGISTRY_REPOSITORY && pr.head.ref.startsWith("codex/publish-"));
}

export async function pullRequest(number) {
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error("Invalid PR number");
  const pr = await github(`/pulls/${number}`);
  if (pr.base.repo.full_name !== REGISTRY_REPOSITORY || pr.base.ref !== "main") throw new Error("Invalid PR base");
  const files = await pages(`/pulls/${number}/files`);
  if (files.length !== pr.changed_files) throw new Error("Incomplete PR file list");
  const { packageID, operation, kind } = classifyPackagePullRequest(files, { isReserved: (id, target) => existsSync(join(target.history, `${id}.json`)) });
  const reviews = await pages(`/pulls/${number}/reviews`);
  // Market 的所有权只按包 ID 记（两类共用一个 ID 空间），evaluation 不带类别；类别留在快照上给发布流程用。
  return { pr, files, kind, evaluation: {
    repository: pr.base.repo.full_name, pr_number: number, head_sha: pr.head.sha, base_sha: pr.base.sha,
    package_id: packageID, operation, actor_github_user_id: String(pr.user.id),
    reviews: reviews.filter(r => r.state !== "PENDING").map(r => ({ reviewer_id: String(r.user.id), review_id: String(r.id),
      commit_id: r.commit_id, state: r.state, submitted_at: r.submitted_at })),
  } };
}
