#!/usr/bin/env node
// 生成 index/themes/v1/index.json：扫描 published-themes/<owner>/<slug>/，合并 manifest 人写字段与
// 从 theme.notchany.json 推导的字段，并用与动作索引同一把 Ed25519 密钥签名。零第三方依赖，Node ≥18。
//
// 与动作索引互不影响：只在主题有发布变化时重建，动作的 v1/v2 索引字节不变。
// 根键是 themes（不是 packages）且带 kind: "theme"：镜像即使把动作索引放到这条路径，App 也解码不过。

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { verifyPublished } from "./publication-lib.mjs";
import { writeIndexSignature } from "./index-signature.mjs";
import { KINDS } from "./kinds.mjs";
import { themeCapabilities } from "./theme-contract.mjs";
import { PREVIEW_GIF_FILE } from "./gif.mjs";

const ROOT = process.cwd();
const kind = KINDS.theme;
const PUBLISHED_DIR = join(ROOT, kind.published);
const INDEX_PATH = join(ROOT, kind.signedIndex);
const publication = verifyPublished(ROOT, kind);

function git(...args) {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

// HEAD commit 时间：同一提交任何时候重跑，产出字节一致。
const headTime = git("log", "-1", "--format=%cI") || new Date().toISOString();

function listDirs(path) {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

function fail(message) {
  console.error(`build-theme-index: ${message}`);
  process.exit(1);
}

const entries = [];
for (const owner of listDirs(PUBLISHED_DIR)) {
  for (const slug of listDirs(join(PUBLISHED_DIR, owner))) {
    const id = `${owner}/${slug}`;
    const relativeDir = `${kind.published}/${id}`;
    const approved = publication.packages[id];
    if (!approved?.active) fail(`${relativeDir} is not approved`);
    const directory = join(PUBLISHED_DIR, owner, slug);
    const themePath = join(directory, kind.file);
    const manifestPath = join(directory, "manifest.json");
    if (!existsSync(themePath) || !existsSync(manifestPath)) fail(`${relativeDir} 缺少 ${kind.file} 或 manifest.json`);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const bytes = readFileSync(themePath);
    const envelope = JSON.parse(bytes.toString("utf8"));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== approved.release.sha256 || manifest.version !== approved.release.version) fail(`${relativeDir} approved release mismatch`);

    const screenshotsDir = join(directory, "screenshots");
    const imagesIn = (dir, prefix) => readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(png|jpe?g)$/.test(entry.name))
      .map(entry => `${prefix}/${entry.name}`)
      .sort();
    const screenshots = existsSync(screenshotsDir) ? imagesIn(screenshotsDir, `${relativeDir}/screenshots`) : [];
    const localizedScreenshots = {};
    if (existsSync(screenshotsDir)) {
      for (const entry of readdirSync(screenshotsDir, { withFileTypes: true }).filter(item => item.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const images = imagesIn(join(screenshotsDir, entry.name), `${relativeDir}/screenshots/${entry.name}`);
        if (images.length) localizedScreenshots[entry.name] = images;
      }
    }

    entries.push({
      names: manifest.names,
      summaries: manifest.summaries,
      ...(manifest.descriptions !== undefined && { descriptions: manifest.descriptions }),
      ...(manifest.default_locale !== undefined && { default_locale: manifest.default_locale }),
      version: manifest.version,
      tags: manifest.tags ?? [],
      ...(manifest.homepage !== undefined && { homepage: manifest.homepage }),
      license: manifest.license,
      ...(approved.release.approved_by?.length && { approved_by: approved.release.approved_by }),
      ...(manifest.min_app_version !== undefined && { min_app_version: manifest.min_app_version }),
      package_id: id,
      path: `${relativeDir}/${kind.file}`,
      ...(existsSync(join(directory, "icon.png")) && { icon_path: `${relativeDir}/icon.png` }),
      ...(existsSync(join(directory, PREVIEW_GIF_FILE)) && { gif_path: `${relativeDir}/${PREVIEW_GIF_FILE}` }),
      history_path: `${kind.history}/${id}.json`,
      id: envelope.theme.id,
      kind: "theme",
      envelope_version: envelope.notchany_theme,
      sha256,
      size_bytes: bytes.length,
      ...themeCapabilities(envelope.theme),
      screenshots,
      ...(Object.keys(localizedScreenshots).length && { localized_screenshots: localizedScreenshots }),
      published_at: approved.first_published_at || approved.release.published_at || null,
      updated_at: approved.release.published_at || approved.release.merged_at || null,
    });
  }
}
entries.sort((a, b) => (a.package_id < b.package_id ? -1 : 1));

const index = { index_schema: 1, kind: "theme", generated_at: headTime, themes: entries };
mkdirSync(join(ROOT, "index", "themes", "v1"), { recursive: true });
writeFileSync(INDEX_PATH, JSON.stringify(index, null, 2) + "\n");
const signed = writeIndexSignature(INDEX_PATH);
console.log(`已生成 ${kind.signedIndex}（${entries.length} 个主题，generated_at=${headTime}，${signed ? "已签名" : "未签名"}）`);
