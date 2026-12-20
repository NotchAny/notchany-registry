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
  assert.match(problems(themeEnvelope("alice/lanterns", { version: 5 })).join("\n"), /notchany_theme 必须为 1–4/);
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

test("envelope v4: expand, reveal, actors, sprite frames and flyby via require v4 and stay within the App limits", () => {
  const sprite = [{ id: "lantern", file: "assets/lantern.png", scale: 3, frames: { columns: 4, rows: 4, count: 14 } }];
  const kitten = {
    expand: { duration_ms: 520, bounce: 0.1, repeat: "daily_first" },
    reveal: { preset: "wipe", softness: 28, follow: { actor: "kitten" }, repeat: "daily_first" },
    assets: sprite,
    actors: [{ id: "kitten", asset: "lantern", height: 26, clips: { idle: { frames: [0] }, walk: { frames: [1, 2] }, jump: { frames: [3] } }, repeat: "every_expand" }],
    bursts: [{ id: "dash", preset: "flyby", asset: "lantern", via: [{ anchor: "content.center" }], fps: 12, repeat: "daily_first" }],
  };
  const full = themeEnvelope("alice/lanterns", { theme: kitten });
  assert.equal(full.notchany_theme, 4);
  assert.deepEqual(problems(full), []);
  // 每一项单独出现都要 v4：旧版 App 会静默丢掉这些键（嵌套的 frames、via、fps 也一样）
  for (const theme of [
    { expand: kitten.expand }, { reveal: { preset: "fade", repeat: "every_expand" } }, { actors: kitten.actors, assets: sprite },
    { assets: sprite }, { bursts: [{ id: "dash", preset: "flyby", via: [{ anchor: "content.center" }] }] },
    { bursts: [{ id: "dash", preset: "flyby", fps: 10 }] },
    { bursts: [{ id: "swing", preset: "flyby", tether: { anchor: { anchor: "tray.top_center" } } }] },
    { bursts: [{ id: "swing", preset: "flyby", easing: "ease_in_out" }] },
    { bursts: [{ id: "swing", preset: "flyby", trail: false }] },
  ]) {
    assert.match(problems(themeEnvelope("alice/lanterns", { version: 3, theme })).join("\n"), /须为封套 v4/, JSON.stringify(theme));
  }
  // 空的 via、null 的 expand 不算用到
  assert.equal(themeEnvelope("alice/lanterns", { theme: { bursts: [{ id: "dash", preset: "flyby", via: [] }], expand: null } }).notchany_theme, 1);

  const bad = theme => problems(themeEnvelope("alice/lanterns", { theme })).join("\n");
  assert.match(bad({ expand: { duration_ms: 300, repeat: "every_expand" } }), /expand 的 duration_ms 须在 350–1000/);
  assert.match(bad({ expand: { duration_ms: 500, bounce: 0.5, repeat: "every_expand" } }), /bounce 须在 0–0.3/);
  assert.match(bad({ reveal: { repeat: "every_expand" } }), /reveal 必须是带 preset 的对象/);
  assert.match(bad({ reveal: { preset: "wipe", duration_ms: 2500, repeat: "every_expand" } }), /duration_ms 须在 200–2000/);
  assert.match(bad({ reveal: { preset: "wipe", delay_ms: 1600, repeat: "every_expand" } }), /delay_ms 须在 0–1500/);
  assert.match(bad({ reveal: { preset: "wipe", softness: 60, repeat: "every_expand" } }), /softness 须在 0–48/);
  assert.match(bad({ actors: [kitten.actors[0], { ...kitten.actors[0], id: "b" }, { ...kitten.actors[0], id: "c" }], assets: sprite }), /actors 最多 2 项/);
  assert.match(bad({ actors: [{ ...kitten.actors[0], height: 60 }], assets: sprite }), /height 须在 12–48/);
  assert.match(bad({ bursts: [{ id: "dash", preset: "flyby", via: Array.from({ length: 7 }, () => ({ anchor: "content.center" })) }] }), /via 最多 6 个/);
  assert.match(bad({ bursts: [{ id: "dash", preset: "flyby", fps: 30 }] }), /fps 须在 1–24/);
  // 挂线：挂点必填，松手进度与线宽在上限内；trail 只能是布尔
  assert.equal(bad({ bursts: [{ id: "swing", preset: "flyby", tether: { anchor: { anchor: "tray.top_center" }, release: 0.7, width: 1.2 }, easing: "ease_in_out", trail: false }] }), "");
  assert.match(bad({ bursts: [{ id: "swing", preset: "flyby", tether: { release: 0.7 } }] }), /tether 须有挂点 anchor/);
  assert.match(bad({ bursts: [{ id: "swing", preset: "flyby", tether: { anchor: { anchor: "tray.top_center" }, release: 0 } }] }), /release 在 0.05–1/);
  assert.match(bad({ bursts: [{ id: "swing", preset: "flyby", tether: { anchor: { anchor: "tray.top_center" }, width: 9 } }] }), /width 在 0.5–4/);
  assert.match(bad({ bursts: [{ id: "swing", preset: "flyby", trail: "no" }] }), /trail 须是 true \/ false/);
  // 精灵图：帧数上限、count、整除与单帧像素（测试图 512×512）
  const frames = value => bad({ assets: [{ id: "lantern", file: "assets/lantern.png", frames: value }] });
  assert.match(frames({ columns: 16, rows: 8 }), /最多 64 帧/);
  assert.match(frames({ columns: 4, rows: 4, count: 17 }), /count 不超过列 × 行/);
  assert.match(frames({ columns: 3, rows: 4 }), /须能整除成 3 列 × 4 行/);
  assert.equal(frames({ columns: 64, rows: 1 }), "", "8px 一帧正好够");
});
