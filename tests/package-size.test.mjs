import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { PACKAGE_MAX_BYTES, PACKAGE_MAX_FILES } from "../scripts/publication-lib.mjs";
import { png, themeEnvelope } from "./theme-fixtures.mjs";

const manifest = JSON.stringify({ manifest_version: 1, names: { en: "Demo" }, summaries: { en: "Demo" }, version: "1.0.0", license: "MIT" });
const actionEnvelope = slug => JSON.stringify({ notchany_export: 2, action: { id: `notchany.custom.shell.${slug}`, name: "Demo", kind: "shell", input_kind: "none", script: "true" } });

function directoryBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? directoryBytes(path) : statSync(path).size;
  }
  return total;
}

// 发布时读包的上限（publication-lib 的 tree）在 PR 校验里先拦：超出的包合入后会让整批发布失败
test("check-pr rejects packages and themes that exceed the publication size or file-count limit", t => {
  const root = mkdtempSync(join(tmpdir(), "market-package-size-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(resolve("scripts"), join(root, "scripts"), { recursive: true });
  const put = (path, value) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), value); };
  const dirs = ["packages/alice/demo", "themes/alice/glow"];
  put(`${dirs[0]}/package.notchany.json`, actionEnvelope("demo"));
  put(`${dirs[1]}/theme.notchany.json`, JSON.stringify(themeEnvelope("alice/glow")));
  for (const dir of dirs) {
    put(`${dir}/manifest.json`, manifest);
    put(`${dir}/icon.png`, png);
  }
  const check = () => {
    const result = spawnSync(process.execPath, ["scripts/check-pr.mjs"], { cwd: root, encoding: "utf8", env: { ...process.env, SKIP_MARKET_AUTH: "1" } });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const expectPass = () => { const { status, output } = check(); assert.equal(status, 0, output); };
  const expectRejected = message => {
    const { status, output } = check();
    assert.notEqual(status, 0, output);
    for (const dir of dirs) assert.match(output, new RegExp(`${dir}：${message}`), output);
  };

  expectPass();

  // 体积：恰好等于上限放行，多 1 字节拒收
  for (const dir of dirs) put(`${dir}/data.bin`, Buffer.alloc(PACKAGE_MAX_BYTES - directoryBytes(join(root, dir))));
  expectPass();
  for (const dir of dirs) put(`${dir}/extra.bin`, Buffer.alloc(1));
  expectRejected(`包目录合计 ${PACKAGE_MAX_BYTES + 1} 字节，超过发布上限 25MB`);
  for (const dir of dirs) {
    rmSync(join(root, dir, "data.bin"));
    rmSync(join(root, dir, "extra.bin"));
  }
  expectPass();

  // 文件数：恰好 100 个放行，第 101 个拒收（子目录里的也算）
  for (const dir of dirs) {
    const existing = readdirSync(join(root, dir)).length;
    for (let index = existing; index < PACKAGE_MAX_FILES; index += 1) put(`${dir}/notes/${index}.txt`, "x");
  }
  expectPass();
  for (const dir of dirs) put(`${dir}/notes/one-more.txt`, "x");
  expectRejected(`包目录有 ${PACKAGE_MAX_FILES + 1} 个文件，超过发布上限 ${PACKAGE_MAX_FILES} 个`);
});
