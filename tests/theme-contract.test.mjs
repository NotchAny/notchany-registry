import test from "node:test";
import assert from "node:assert/strict";
import { themeContractProblems, themeCapabilities } from "../scripts/theme-contract.mjs";
import { candidateForPath, marketThemeID, KINDS } from "../scripts/kinds.mjs";
import { themeEnvelope, png } from "./theme-fixtures.mjs";

const problems = (envelope, packageID = "alice/lanterns", manifest = { version: "1.0.0" }) =>
  themeContractProblems(Buffer.from(JSON.stringify(envelope)), packageID, manifest).problems;

test("a well-formed theme package passes and discloses its capabilities", () => {
  assert.deepEqual(problems(themeEnvelope()), []);
  const canvas = themeEnvelope("alice/lanterns", { theme: { canvas: { html: "<canvas></canvas>", css: "", javascript: "1", layer: "above" }, weather: "snow" } });
  assert.equal(canvas.notchany_theme, 2);
  assert.deepEqual(problems(canvas), []);
  assert.deepEqual(themeCapabilities(canvas.theme), { weather: "snow", has_canvas: true, has_drifts: false, decoration_count: 1, burst_count: 0 });
  // 空白画布不算画布
  assert.equal(themeCapabilities({ canvas: { html: " ", css: "", javascript: "" } }).has_canvas, false);
});

test("the theme ID is bound to the package ID and the version to the manifest", () => {
  assert.equal(marketThemeID("Alice-Dev/lanterns"), "market.alice-dev.lanterns");
  assert.match(problems(themeEnvelope("alice/lanterns"), "bob/lanterns").join("\n"), /theme\.id 必须为 market\.bob\.lanterns/);
  assert.match(problems(themeEnvelope(), "alice/lanterns", { version: "1.1.0" }).join("\n"), /须与 manifest\.version/);
});

test("assets must be declared, decodable PNGs within the limits", () => {
  assert.match(problems(themeEnvelope("alice/lanterns", { assets: { extra: png.toString("base64") } })).join("\n"), /未声明的素材：extra/);
  assert.match(problems(themeEnvelope("alice/lanterns", { assets: { lantern: Buffer.from("not a png at all, really").toString("base64") } })).join("\n"), /不是 PNG/);
  const missing = themeEnvelope();
  delete missing.assets.lantern;
  assert.match(problems(missing).join("\n"), /缺少或不是 base64/);
  const wrongFile = themeEnvelope("alice/lanterns", { theme: { assets: [{ id: "lantern", file: "../lantern.png" }] } });
  assert.match(problems(wrongFile).join("\n"), /file 必须为 assets\/lantern\.png/);
});

test("the envelope version cannot understate drifts or a script canvas, and limits are enforced", () => {
  const drifts = themeEnvelope("alice/lanterns", { version: 1, theme: { drifts: [{ id: "petals", assets: ["lantern"] }] } });
  assert.match(problems(drifts).join("\n"), /须为封套 v2/);
  assert.match(problems(themeEnvelope("alice/lanterns", { version: 4 })).join("\n"), /notchany_theme 必须为 1–3/);
  // 节日窗口要 v3，且形状合规
  const festival = { occasions: [{ calendar: "chinese", from: { month: 12, day: "last" }, to: { month: 1, day: 15 } }] };
  assert.deepEqual(problems(themeEnvelope("alice/lanterns", { theme: festival })), []);
  assert.match(problems(themeEnvelope("alice/lanterns", { version: 2, theme: festival })).join("\n"), /须为封套 v3/);
  assert.match(problems(themeEnvelope("alice/lanterns", { theme: { occasions: [{ calendar: "hebrew", from: { month: 1, day: 1 }, to: { month: 1, day: 2 } }] } })).join("\n"), /历法须为/);
  const big = themeEnvelope("alice/lanterns", { theme: { canvas: { html: "", css: "", javascript: "x".repeat(256 * 1024 + 1) } } });
  assert.match(problems(big).join("\n"), /脚本画布超过 256 KiB/);
  const many = themeEnvelope("alice/lanterns", { theme: { decorations: Array.from({ length: 25 }, (_, i) => ({ id: `d${i}`, asset: "lantern" })) } });
  assert.match(problems(many).join("\n"), /decorations 最多 24 项/);
  assert.match(problems({ ...themeEnvelope(), extra: true }).join("\n"), /不允许的字段：extra/);
});

test("candidate paths map to their kind", () => {
  assert.deepEqual(candidateForPath("themes/alice/lanterns/manifest.json"), { kind: KINDS.theme, packageID: "alice/lanterns" });
  assert.deepEqual(candidateForPath("packages/alice/tool/icon.png"), { kind: KINDS.package, packageID: "alice/tool" });
  assert.equal(candidateForPath("published-themes/alice/lanterns/manifest.json"), null);
  assert.equal(candidateForPath("themes/alice"), null);
});

test("only the canonical empty seeds may enable the theme pipeline", async () => {
  const { themeSeedProblem, THEME_SEED_STATE } = await import("../scripts/kinds.mjs");
  assert.equal(themeSeedProblem("published-themes/state.json", THEME_SEED_STATE), null);
  assert.ok(themeSeedProblem("published-themes/state.json", JSON.stringify({ schema: 1, packages: { "a/b": {} }, decisions: [] })));
  const empty = { index_schema: 1, kind: "theme", generated_at: "2026-12-19T00:00:00Z", themes: [] };
  assert.equal(themeSeedProblem("index/themes/v1/index.json", JSON.stringify(empty)), null);
  assert.ok(themeSeedProblem("index/themes/v1/index.json", JSON.stringify({ ...empty, themes: [{ package_id: "a/b" }] })));
  assert.ok(themeSeedProblem("index/themes/v1/index.json", JSON.stringify({ ...empty, extra: 1 })));
  assert.ok(themeSeedProblem("index/themes/v1/index.json.sig", "{}"));
  assert.ok(themeSeedProblem("published/state.json", THEME_SEED_STATE));
});
