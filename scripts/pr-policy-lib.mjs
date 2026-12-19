import { candidateForPath } from "./kinds.mjs";

function candidateFor(path) {
  const candidate = candidateForPath(path);
  if (!candidate) throw new Error(`PR 只允许修改 packages/** 或 themes/**：${path || "unknown"}`);
  return candidate;
}

/**
 * 包 PR 只能动一个包（动作包或主题，二选一），返回包 ID、类别与操作。
 * `options.isReserved(packageID, kind)`：该类别的公开历史里是否已保留这个 ID（重新上架算更新）。
 */
export function classifyPackagePullRequest(files, options = {}) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("PR 没有可授权的包变更");
  }
  const targets = new Map();
  const add = candidate => targets.set(`${candidate.kind.kind}:${candidate.packageID}`, candidate);
  for (const file of files) {
    add(candidateFor(file?.filename));
    if (file.status === "renamed" && file.previous_filename) add(candidateFor(file.previous_filename));
  }
  if (targets.size !== 1) {
    throw new Error(`PR 必须只涉及一个包：${[...targets.keys()].join(", ") || "none"}`);
  }
  const { kind, packageID } = [...targets.values()][0];
  const manifest = files.find((file) => file.filename === `${kind.candidates}/${packageID}/manifest.json`);
  const operation = manifest?.status === "added"
    ? options.isReserved?.(packageID, kind) ? "update" : "create"
    : manifest?.status === "removed" ? "unlist" : "update";
  return { packageID, operation, kind: kind.kind };
}

export function classifyMergedPackage({ existsNow, existedBefore, hasHistory }) {
  if (!existsNow) return "unlist";
  return existedBefore || hasHistory ? "update" : "create";
}
