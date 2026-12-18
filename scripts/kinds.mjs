// 市场包的两类：动作 / 小组件（package）与托盘主题（theme）。
// 两类的候选目录、发布快照、历史与索引互不相交；owner/slug 在两类之间全局唯一（Market 的所有权只按包 ID 记）。
// 主题管线以 published-themes/state.json 是否存在为开关：没有这份状态文件的仓库（含旧的演练仓库）行为与只有动作包时完全一致。
import { existsSync } from "node:fs";
import { join } from "node:path";

export const KINDS = Object.freeze({
  package: Object.freeze({
    kind: "package",
    candidates: "packages",
    published: "published",
    history: "history/v1",
    file: "package.notchany.json",
    indexes: Object.freeze(["index/v1/index.json", "index/v2/index.json"]),
    signedIndex: "index/v2/index.json",
    indexKey: "packages",
  }),
  theme: Object.freeze({
    kind: "theme",
    candidates: "themes",
    published: "published-themes",
    history: "history/themes/v1",
    file: "theme.notchany.json",
    indexes: Object.freeze(["index/themes/v1/index.json"]),
    signedIndex: "index/themes/v1/index.json",
    indexKey: "themes",
  }),
});

export const ALL_KINDS = Object.freeze([KINDS.package, KINDS.theme]);

/** 本仓库启用的类别：动作包恒启用；主题要有发布状态文件。 */
export function enabledKinds(root = process.cwd()) {
  return ALL_KINDS.filter(kind => kind === KINDS.package || existsSync(join(root, kind.published, "state.json")));
}

/** 候选路径 → { kind, packageID }；不在任何候选目录下返回 null。 */
export function candidateForPath(path) {
  if (typeof path !== "string") return null;
  for (const kind of ALL_KINDS) {
    if (!path.startsWith(`${kind.candidates}/`)) continue;
    const parts = path.split("/");
    return parts.length >= 4 && parts[1] && parts[2] ? { kind, packageID: `${parts[1]}/${parts[2]}` } : null;
  }
  return null;
}

/** 主题包在 App 里的主题 ID：market.<owner 小写>.<slug>。 */
export function marketThemeID(packageID) {
  const [owner, slug] = packageID.split("/");
  return `market.${owner.toLowerCase()}.${slug}`;
}

// 启用主题管线的「种子」：维护 PR 只能新增这两份内容恒定的空文件（不含任何包，没有可授权的内容），
// 合入后由 CI 的仅签名发布给空主题索引补签名。
export const THEME_SEED_STATE = JSON.stringify({ schema: 1, packages: {}, decisions: [] }, null, 2) + "\n";

/** 维护 PR 新增的种子文件是否合规；返回问题描述，合规返回 null。 */
export function themeSeedProblem(path, text) {
  if (path === `${KINDS.theme.published}/state.json`) {
    return text === THEME_SEED_STATE ? null : "published-themes/state.json 必须是空的发布状态";
  }
  if (path === KINDS.theme.signedIndex) {
    let index;
    try { index = JSON.parse(text); } catch { return "主题索引不是合法 JSON"; }
    const keys = Object.keys(index ?? {}).sort().join(",");
    const ok = keys === "generated_at,index_schema,kind,themes" && index.index_schema === 1 && index.kind === "theme"
      && typeof index.generated_at === "string" && Number.isFinite(Date.parse(index.generated_at))
      && Array.isArray(index.themes) && index.themes.length === 0;
    return ok ? null : "主题索引种子必须是空的主题索引";
  }
  return "不是主题管线的种子文件";
}
