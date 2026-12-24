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
  assert.equal(canvas.notchany_theme, 5);
  assert.deepEqual(problems(canvas), []);
  assert.deepEqual(themeCapabilities(canvas.theme), { weather: "snow", has_canvas: true, decoration_count: 1, emitter_count: 0, actor_count: 0 });
  // 二级发射器（sub_only）不算一个发射器
  const fireworks = { emitters: [{ id: "rocket", particle: { shape: "spark" }, on_death: ["pop"] }, { id: "pop", sub_only: true, particle: { shape: "spark" } }] };
  assert.equal(themeCapabilities(fireworks).emitter_count, 1);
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

test("only envelopes v5–v7 with schema 2 are accepted, old-format keys are rejected with guidance, and limits are enforced", () => {
  assert.match(problems(themeEnvelope("alice/lanterns", { version: 4 })).join("\n"), /notchany_theme 必须为 5–7/);
  assert.match(problems(themeEnvelope("alice/lanterns", { theme: { schema_version: 1 } })).join("\n"), /schema_version 必须为 2/);
  const old = problems(themeEnvelope("alice/lanterns", { theme: {
    bursts: [{ id: "fw", preset: "fireworks" }],
    drifts: [{ id: "petals", assets: ["lantern"] }],
    decorations: [{ id: "lantern", asset: "lantern", anchor: "band.left_inner", entrance: { preset: "drop" }, glow: { color: "#FFF", radius: 8, opacity: 0.2, pulse: true } }],
    actors: [{ id: "cat", asset: "lantern", height: 24, clips: { idle: { frames: [0] } }, behavior: {}, repeat: "every_expand" }],
  } })).join("\n");
  assert.match(old, /theme\.bursts 是旧格式.*emitters/);
  assert.match(old, /theme\.drifts 是旧格式.*landing/);
  assert.match(old, /entrance \/ idle 是旧格式：改用 tracks/);
  assert.match(old, /glow\.pulse 是旧格式/);
  assert.match(old, /behavior 是旧格式：改用 locomotion 与 reactions/);
  // 节日窗口形状
  const festival = { occasions: [{ calendar: "chinese", from: { month: 12, day: "last" }, to: { month: 1, day: 15 } }] };
  assert.deepEqual(problems(themeEnvelope("alice/lanterns", { theme: festival })), []);
  assert.match(problems(themeEnvelope("alice/lanterns", { theme: { occasions: [{ calendar: "hebrew", from: { month: 1, day: 1 }, to: { month: 1, day: 2 } }] } })).join("\n"), /历法须为/);
  const big = themeEnvelope("alice/lanterns", { theme: { canvas: { html: "", css: "", javascript: "x".repeat(256 * 1024 + 1) } } });
  assert.match(problems(big).join("\n"), /脚本画布超过 256 KiB/);
  const many = themeEnvelope("alice/lanterns", { theme: { decorations: Array.from({ length: 25 }, (_, i) => ({ id: `d${i}`, asset: "lantern" })) } });
  assert.match(problems(many).join("\n"), /decorations 最多 24 项/);
  assert.match(problems({ ...themeEnvelope(), extra: true }).join("\n"), /不允许的字段：extra/);
});

test("the script canvas is counted on its own: a 100 KiB canvas passes as envelope v6 and v5 is refused", () => {
  const big = themeEnvelope("alice/lanterns", { theme: { canvas: { html: "", css: "", javascript: "// " + "x".repeat(100 * 1024) } } });
  assert.equal(big.notchany_theme, 6);
  assert.deepEqual(problems(big), []);
  assert.match(problems({ ...big, notchany_theme: 5 }).join("\n"), /须为封套 v6/);
  // 不含画布的部分超过 64 KiB 仍然拒绝
  const bloated = themeEnvelope("alice/lanterns", { theme: { names: { "zh-Hans": "灯笼", en: "x".repeat(64 * 1024) } } });
  assert.match(problems(bloated).join("\n"), /主题 JSON（不含脚本画布）超过 64 KiB/);
  // 小主题仍是 v5；不超过当前版本的 v6、v7 也接受（与 App 解码一致）
  assert.equal(themeEnvelope().notchany_theme, 5);
  assert.deepEqual(problems({ ...themeEnvelope(), notchany_theme: 6 }), []);
  assert.deepEqual(problems({ ...themeEnvelope(), notchany_theme: 7 }), []);
  assert.match(problems({ ...themeEnvelope(), notchany_theme: 8 }).join("\n"), /notchany_theme 必须为 5–7/);
});

test("a canvas that reads theme assets is envelope v7; its asset list and show duration are checked", () => {
  const canvas = extra => ({ canvas: { html: "<img>", css: "", javascript: "1", ...extra } });
  const reading = themeEnvelope("alice/lanterns", { theme: canvas({ assets: ["lantern"], show_duration_ms: 15000 }) });
  assert.equal(reading.notchany_theme, 7);
  assert.deepEqual(problems(reading), []);
  // 声明了素材却写成 v6：旧版本加载不出这些图，拒绝
  assert.match(problems({ ...reading, notchany_theme: 6 }).join("\n"), /声明了素材（canvas\.assets）的主题须为封套 v7/);
  // 只声明开场时长不升版；时长不设上限
  assert.equal(themeEnvelope("alice/lanterns", { theme: canvas({ show_duration_ms: 600000 }) }).notchany_theme, 5);
  assert.deepEqual(problems(themeEnvelope("alice/lanterns", { theme: canvas({ show_duration_ms: 600000 }) })), []);
  const bad = theme => problems(themeEnvelope("alice/lanterns", { theme, version: 7 })).join("\n");
  assert.match(bad(canvas({ assets: ["ghost"] })), /"ghost" 不是已声明的素材/);
  assert.match(bad(canvas({ assets: ["lantern", "lantern"] })), /重复声明了 lantern/);
  assert.match(bad(canvas({ assets: "lantern" })), /canvas\.assets 必须是素材 id 的数组/);
  assert.match(bad(canvas({ show_duration_ms: -1 })), /show_duration_ms 须为非负整数/);
  assert.match(bad(canvas({ show_duration_ms: 1.5 })), /show_duration_ms 须为非负整数/);
});

test("schema 2 blocks: tracks, one-shot decorations and emitters stay within the App limits", () => {
  const bad = theme => problems(themeEnvelope("alice/lanterns", { theme })).join("\n");
  const lantern = extra => ({ decorations: [{ id: "lantern", asset: "lantern", anchor: "band.left_inner", ...extra }] });
  const swing = { property: "rotation", keys: [[0, 0], [700, 3, "sine_out"], [2100, -3, "sine_in_out"], [2800, 0, "sine_in"]], loop: "loop" };
  const sleigh = {
    id: "sleigh", asset: "lantern", anchor: "band.left_edge", offset: [-50, 0],
    once: { start_ms: 400, duration_ms: 6500, repeat: "every_expand" },
    tracks: [{ property: "path", keys: [[0, 0], [6500, 1]], to: [{ anchor: "band.right_edge", offset: [50, 0] }], orient: "tilt", flip: true,
      tether: { anchor: { anchor: "tray.top_center" }, release: 0.7, width: 1.2 } }],
  };
  const emitters = [
    { id: "rocket", source: { at: { anchor: "band.left_center" } }, emission: { start_ms: 900 }, particle: { shape: "spark", colors: ["#F1CE91"], size: [1.5, 2] },
      motion: { target: { to: { anchor: "band.left_center", offset: [0, -30] } } }, life_ms: [700, 700], on_death: ["pop"], repeat: "daily_first" },
    { id: "pop", sub_only: true, emission: { count: 21 }, particle: { shape: "spark", colors: ["#F1CE91"], size: [1.2, 1.8] }, life_ms: [600, 900] },
  ];
  assert.equal(bad({ ...lantern({ tracks: [swing] }), emitters }), "");
  assert.equal(bad({ decorations: [sleigh] }), "");
  assert.match(bad(lantern({ tracks: Array.from({ length: 9 }, () => swing) })), /tracks 最多 8 条/);
  assert.match(bad(lantern({ tracks: [{ ...swing, keys: Array.from({ length: 17 }, (_, i) => [i * 100, 0]) }] })), /keys 最多 16 个/);
  assert.match(bad(lantern({ tracks: [{ ...swing, keys: [[0, 0], [12000, 1]] }] })), /时刻毫秒\(0–10000\)/);
  assert.match(bad(lantern({ tracks: [{ ...swing, keys: [{ t: 0, v: 1 }] }] })), /形如 \[时刻毫秒/);
  assert.match(bad(lantern({ tracks: [{ keys: [[0, 1]] }] })), /须有 property/);
  assert.match(bad({ decorations: [{ ...sleigh, tracks: [{ ...sleigh.tracks[0], to: Array.from({ length: 8 }, () => ({ anchor: "tray.center" })) }] }] }), /to 最多 7 个点/);
  assert.match(bad({ decorations: [{ ...sleigh, tracks: [{ ...sleigh.tracks[0], tether: { release: 0.7 } }] }] }), /tether 须有挂点 anchor/);
  assert.match(bad(lantern({ tracks: [{ property: "frame", fps: 40 }] })), /fps 须在 1–24/);
  assert.match(bad({ decorations: [{ ...sleigh, once: { start_ms: 9000, duration_ms: 2000, repeat: "every_expand" } }] }), /once 须有 duration_ms 与 repeat，并在展开后 10 秒内播完/);
  assert.match(bad({ decorations: [{ ...sleigh, once: { duration_ms: 2000 } }] }), /once 须有 duration_ms 与 repeat/);
  assert.match(bad({ emitters: Array.from({ length: 13 }, (_, i) => ({ id: `e${i}`, particle: { shape: "dot" } })) }), /emitters 最多 12 项/);
  assert.match(bad({ emitters: [{ id: "x", emission: 3 }] }), /须有 particle 对象/);
});

test("actors, expand and sprite frames stay within the App limits", () => {
  const sprite = [{ id: "lantern", file: "assets/lantern.png", scale: 3, frames: { columns: 4, rows: 4, count: 14 } }];
  const kitten = {
    expand: { duration_ms: 520, bounce: 0.1, repeat: "daily_first" },
    assets: sprite,
    actors: [{ id: "kitten", asset: "lantern", height: 26, clips: { idle: { frames: [0] }, walk: { frames: [1, 2] }, jump: { frames: [3] } },
      locomotion: { mode: "walk_hop" }, reactions: [{ on: "pointer_near", do: "flee" }], repeat: "every_expand" }],
  };
  assert.deepEqual(problems(themeEnvelope("alice/lanterns", { theme: kitten })), []);
  const bad = theme => problems(themeEnvelope("alice/lanterns", { theme })).join("\n");
  assert.match(bad({ expand: { duration_ms: 300, repeat: "every_expand" } }), /expand 的 duration_ms 须在 350–1000/);
  assert.match(bad({ expand: { duration_ms: 500, bounce: 0.5, repeat: "every_expand" } }), /bounce 须在 0–0.3/);
  assert.match(bad({ actors: [kitten.actors[0], { ...kitten.actors[0], id: "b" }, { ...kitten.actors[0], id: "c" }], assets: sprite }), /actors 最多 2 项/);
  assert.match(bad({ actors: [{ ...kitten.actors[0], height: 60 }], assets: sprite }), /height 须在 12–48/);
  // 揭幕已随 App 去掉：残留的 reveal 键不校验（App 解码时同样忽略）
  assert.equal(bad({ reveal: { preset: "wipe", duration_ms: 99999 } }), "");
  // 角色片段的引入帧 lead 与长帧序列由 App 校验，契约照常放行
  const leadClips = { ...kitten.actors[0].clips, sit: { lead: [0, 1, 2], frames: Array.from({ length: 40 }, (_, index) => index % 14), fps: 6 } };
  assert.equal(bad({ actors: [{ ...kitten.actors[0], clips: leadClips }], assets: sprite }), "");
  // 精灵图：帧数上限、count、整除与单帧像素（测试图 512×512）
  const frames = value => bad({ assets: [{ id: "lantern", file: "assets/lantern.png", frames: value }] });
  assert.match(frames({ columns: 16, rows: 8 }), /最多 64 帧/);
  assert.match(frames({ columns: 4, rows: 4, count: 17 }), /count 不超过列 × 行/);
  assert.match(frames({ columns: 3, rows: 4 }), /须能整除成 3 列 × 4 行/);
  assert.equal(frames({ columns: 64, rows: 1 }), "", "8px 一帧正好够");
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
