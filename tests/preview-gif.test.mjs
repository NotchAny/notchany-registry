import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { hash, treeHash, verifyPublishedIndex } from "../scripts/publication-lib.mjs";
import { KINDS } from "../scripts/kinds.mjs";
import { MAX_PREVIEW_GIF_BYTES, previewGifProblems, readGifDimensions } from "../scripts/gif.mjs";
import { gif } from "./gif-fixtures.mjs";
import { png, themeEnvelope } from "./theme-fixtures.mjs";

const manifest = JSON.stringify({ manifest_version: 1, names: { en: "Demo" }, summaries: { en: "Demo" }, version: "1.0.0", license: "MIT" });
const actionEnvelope = slug => JSON.stringify({ notchany_export: 2, action: { id: `notchany.custom.shell.${slug}`, name: "Demo", kind: "shell", input_kind: "none", script: "true" } });

function drillRepo(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(resolve("scripts"), join(root, "scripts"), { recursive: true });
  const put = (path, value) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), value); };
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  return { root, put, git };
}

test("preview.gif rules read only the GIF header: signature, size and logical screen limits are inclusive", () => {
  assert.deepEqual(readGifDimensions(gif({ width: 480, height: 270, frames: 2 })), { width: 480, height: 270 });
  assert.deepEqual(readGifDimensions(gif({ width: 1600, height: 64, version: "87a" })), { width: 1600, height: 64 });
  assert.throws(() => readGifDimensions(gif().subarray(0, 9)), /GIF 文件不完整/);
  assert.throws(() => readGifDimensions(png), /文件签名不是 GIF87a\/GIF89a/);
  assert.deepEqual(previewGifProblems(gif({ width: 64, height: 1600, size: MAX_PREVIEW_GIF_BYTES })), []);
  assert.deepEqual(previewGifProblems(gif({ size: MAX_PREVIEW_GIF_BYTES + 1 })), [`超过 4MB（现 ${MAX_PREVIEW_GIF_BYTES + 1} 字节）`]);
  assert.deepEqual(previewGifProblems(gif({ width: 63, height: 64 })), ["宽高必须在 64–1600px（现 63×64）"]);
  assert.deepEqual(previewGifProblems(gif({ width: 64, height: 1601 })), ["宽高必须在 64–1600px（现 64×1601）"]);
  assert.deepEqual(previewGifProblems(Buffer.concat([Buffer.from("GIF88a"), gif().subarray(6)])), ["无效：文件签名不是 GIF87a/GIF89a"]);
});

test("check-pr accepts an optional root preview.gif for packages and themes and rejects every other GIF", t => {
  const { root, put } = drillRepo(t, "market-preview-gif-check-");
  const dirs = ["packages/alice/demo", "themes/alice/glow"];
  put(`${dirs[0]}/package.notchany.json`, actionEnvelope("demo"));
  put(`${dirs[1]}/theme.notchany.json`, JSON.stringify(themeEnvelope("alice/glow")));
  for (const dir of dirs) {
    put(`${dir}/manifest.json`, manifest);
    put(`${dir}/icon.png`, png);
  }
  const both = (path, bytes) => { for (const dir of dirs) put(`${dir}/${path}`, bytes); };
  const removeBoth = path => { for (const dir of dirs) rmSync(join(root, dir, path), { recursive: true, force: true }); };
  const check = () => {
    const result = spawnSync(process.execPath, ["scripts/check-pr.mjs"], { cwd: root, encoding: "utf8", env: { ...process.env, SKIP_MARKET_AUTH: "1" } });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const expectPass = () => { const { status, output } = check(); assert.equal(status, 0, output); };
  // 动作包与主题各报一次同一句话
  const expectRejected = message => {
    const { status, output } = check();
    assert.notEqual(status, 0, output);
    for (const dir of dirs) assert.ok(output.includes(`${dir}：${message}`), output);
    return output;
  };

  // 可选：不带也通过；多帧 GIF89a、GIF87a 与宽高、体积的上下限都放行
  expectPass();
  both("preview.gif", gif({ width: 64, height: 1600, frames: 3 }));
  expectPass();
  both("preview.gif", gif({ width: 1600, height: 64, version: "87a", size: MAX_PREVIEW_GIF_BYTES }));
  expectPass();

  both("preview.gif", gif({ size: MAX_PREVIEW_GIF_BYTES + 1 }));
  expectRejected(`preview.gif 超过 4MB（现 ${MAX_PREVIEW_GIF_BYTES + 1} 字节）`);
  both("preview.gif", gif({ width: 63, height: 64 }));
  expectRejected("preview.gif 宽高必须在 64–1600px（现 63×64）");
  both("preview.gif", gif({ width: 640, height: 1601 }));
  expectRejected("preview.gif 宽高必须在 64–1600px（现 640×1601）");
  both("preview.gif", png);
  expectRejected("preview.gif 无效：文件签名不是 GIF87a/GIF89a");
  both("preview.gif", gif().subarray(0, 9));
  expectRejected("preview.gif 无效：GIF 文件不完整");

  // 截图仍只收 PNG/JPEG：别处的 GIF（根目录已有合规的 preview.gif 也一样）只报一句，指向 preview.gif
  both("preview.gif", gif({ frames: 2 }));
  for (const path of ["screenshots/demo.gif", "screenshots/en/demo.gif", "assets/loop.gif"]) {
    both(path, gif({ frames: 2 }));
    const output = expectRejected(`不接受 ${path}；GIF 只能作为包根目录的 preview.gif 提交（截图只允许 PNG/JPEG）`);
    assert.doesNotMatch(output, /demo\.gif 只允许 PNG\/JPEG/);
    removeBoth(path.split("/")[0]);
  }
  // 文件名大小写也要精确（大小写不敏感的文件系统上同样拒收）
  removeBoth("preview.gif");
  both("Preview.GIF", gif());
  expectRejected("不接受 Preview.GIF；GIF 只能作为包根目录的 preview.gif 提交（截图只允许 PNG/JPEG）");
  removeBoth("Preview.GIF");

  // 必须是普通文件：指向合规 GIF 的符号链接与同名目录都拒收
  put("outside.gif", gif());
  for (const dir of dirs) symlinkSync(join(root, "outside.gif"), join(root, dir, "preview.gif"));
  expectRejected("preview.gif 必须是普通文件（不能是符号链接或目录）");
  removeBoth("preview.gif");
  both("preview.gif/frame.png", png);
  expectRejected("preview.gif 必须是普通文件（不能是符号链接或目录）");
  removeBoth("preview.gif");

  both("preview.gif", gif({ width: 480, height: 270, frames: 2 }));
  expectPass();
});

test("index builders put gif_path right after icon_path only when the published package ships preview.gif", t => {
  const { root, put, git } = drillRepo(t, "market-preview-gif-index-");
  const preview = gif({ width: 480, height: 270, frames: 2 });
  // 每类一个带动图、一个不带
  const packages = new Map([
    [KINDS.package, {
      "alice/animated": { "package.notchany.json": Buffer.from(actionEnvelope("animated")), "preview.gif": preview },
      "alice/still": { "package.notchany.json": Buffer.from(actionEnvelope("still")) },
    }],
    [KINDS.theme, {
      "alice/glow": { "theme.notchany.json": Buffer.from(JSON.stringify(themeEnvelope("alice/glow"))), "preview.gif": preview },
      "alice/plain": { "theme.notchany.json": Buffer.from(JSON.stringify(themeEnvelope("alice/plain"))) },
    }],
  ]);
  for (const [kind, items] of packages) {
    for (const [id, extra] of Object.entries(items)) {
      items[id] = { "manifest.json": Buffer.from(manifest), "icon.png": png, ...extra };
      for (const [path, bytes] of Object.entries(items[id])) put(`${kind.published}/${id}/${path}`, bytes);
    }
  }
  git("init", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com"); git("add", "."); git("commit", "-m", "published");
  const source = git("rev-parse", "HEAD");
  for (const [kind, items] of packages) {
    const state = { schema: 1, packages: {}, decisions: [] };
    for (const [id, files] of Object.entries(items)) {
      state.packages[id] = { active: true, source_commit: source, tree_hash: treeHash(files),
        release: { version: "1.0.0", sha256: hash(files[kind.file]), source_commit: source, merged_at: null, pr: null, contributors: [] } };
    }
    put(`${kind.published}/state.json`, JSON.stringify(state));
  }
  execFileSync(process.execPath, ["scripts/build-index.mjs"], { cwd: root });
  execFileSync(process.execPath, ["scripts/build-theme-index.mjs"], { cwd: root });

  const read = path => JSON.parse(readFileSync(join(root, path), "utf8"));
  for (const [kind, path] of [[KINDS.package, "index/v1/index.json"], [KINDS.package, "index/v2/index.json"], [KINDS.theme, KINDS.theme.signedIndex]]) {
    const index = read(path);
    const [animatedID, stillID] = Object.keys(packages.get(kind));
    const entry = id => index[kind.indexKey].find(item => item.package_id === id);
    assert.equal(entry(animatedID).gif_path, `${kind.published}/${animatedID}/preview.gif`, path);
    const keys = Object.keys(entry(animatedID));
    assert.equal(keys[keys.indexOf("icon_path") + 1], "gif_path", path);
    assert.equal("gif_path" in entry(stillID), false, path);
    assert.doesNotThrow(() => verifyPublishedIndex(index, root, kind));
    // 与图标、截图同一条校验：不能借用别的包的动图，也不能指向快照里不存在的文件
    for (const borrowed of [entry(animatedID).gif_path, `${kind.published}/${stillID}/preview.gif`]) {
      const tampered = structuredClone(index);
      tampered[kind.indexKey].find(item => item.package_id === stillID).gif_path = borrowed;
      assert.throws(() => verifyPublishedIndex(tampered, root, kind), /Invalid published asset path/, path);
    }
  }
});
