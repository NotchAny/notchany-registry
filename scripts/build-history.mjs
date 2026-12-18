#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { historyDocument } from "./history-lib.mjs";
import { readState } from "./publication-lib.mjs";
import { enabledKinds } from "./kinds.mjs";

// 公开历史只追加发布状态中的版本，候选源码的 manifest 变化不构成发布事实。
// 动作包写 history/v1，主题写 history/themes/v1（启用主题管线后）。
function buildHistory(kind) {
  const publication = readState(process.cwd(), kind);
  for (const [id, item] of Object.entries(publication.packages)) {
    if (!item.release) continue;
    const path = join(kind.history, `${id}.json`);
    const existing = existsSync(path) ? JSON.parse(readFileSync(path,"utf8")) : { releases: [] };
    const releases = existing.releases || [];
    const same = releases.find(r => r.version === item.release.version);
    if (same && same.sha256 !== item.release.sha256) throw new Error(`Published version reused: ${id}`);
    if (!same) releases.push(item.release);
    mkdirSync(dirname(path),{ recursive: true });
    writeFileSync(path,JSON.stringify(historyDocument(id,releases),null,2)+"\n");
  }
}

// 发布时只重建有发布变化的类别（--kind package|theme，可重复）；不带参数重建全部已启用类别。
const requested = process.argv.flatMap((arg, i, all) => arg === "--kind" ? [all[i + 1]] : []);
for (const kind of enabledKinds()) if (!requested.length || requested.includes(kind.kind)) buildHistory(kind);
console.log("Published history verified");
