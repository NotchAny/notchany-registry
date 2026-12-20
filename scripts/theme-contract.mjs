// 托盘主题包的结构与上限：与 App Core 的 TrayThemeLimits / TrayThemeExportEnvelope 保持一致。
// 只校验数据形状、身份、素材与总量；锚点、预设等语义由 App 的 TrayThemeValidator 在安装与应用时再校验一遍
// （未知关键字在 App 里报「需要更新」而不是被静默改义）。不执行包内任何脚本。
import { readPngDimensions } from "./png.mjs";
import { marketThemeID } from "./kinds.mjs";

export const THEME_LIMITS = Object.freeze({
  maxEnvelopeBytes: 4 * 1024 * 1024,
  maxDocumentBytes: 64 * 1024,
  maxAssets: 16,
  minAssetPixels: 4,
  maxAssetPixels: 512,
  maxAssetBytes: 256 * 1024,
  maxTotalAssetBytes: 2 * 1024 * 1024,
  maxDecorations: 24,
  maxBursts: 8,
  maxDrifts: 2,
  maxCanvasBytes: 256 * 1024,
  maxNameLength: 40,
  maxDescriptionLength: 200,
  maxLocales: 12,
  maxOccasions: 4,
  // 封套 v4（2026-12-20）：外形节奏、揭幕、角色、精灵图切帧与飞越经由点
  maxActors: 2,
  maxSpriteFrames: 64,
  minSpriteFramePixels: 8,
  spriteFPS: [1, 24],
  flybyMaxVia: 6,
  expandDurationMS: [350, 1000],
  expandMaxBounce: 0.3,
  revealDurationMS: [200, 2000],
  revealMaxDelayMS: 1500,
  revealSoftness: [0, 48],
  actorHeight: [12, 48],
  flybyTetherRelease: [0.05, 1],
  flybyTetherWidth: [0.5, 4],
});
export const THEME_ENVELOPE_VERSION = 4;

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,127}$/;
const ITEM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const LOCALE_PATTERN = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/;
const WEATHER = new Set(["off", "autumn_leaves", "snow", "rain", "thunderstorm"]);

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const utf8 = text => Buffer.byteLength(text, "utf8");

const present = value => value !== undefined && value !== null;
const listOf = (theme, key) => (Array.isArray(theme?.[key]) ? theme[key] : []);
const inRange = (value, [low, high]) => typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;

/**
 * 主题实际需要的最低封套版本（与 Core requiredVersion 同一判定）。
 * 旧版 App 解码会静默丢掉不认识的键（含素材的 frames、飞越的 via / fps 这类嵌套键），所以按用到的能力升版，让旧版拒绝。
 */
export function requiredThemeEnvelopeVersion(theme) {
  if (present(theme?.expand) || present(theme?.reveal) || listOf(theme, "actors").length
    || listOf(theme, "assets").some(asset => present(asset?.frames))
    || listOf(theme, "bursts").some(burst => (Array.isArray(burst?.via) && burst.via.length) || present(burst?.fps)
      || present(burst?.tether) || present(burst?.easing) || burst?.trail === false)) return 4;
  if (listOf(theme, "occasions").length) return 3;
  return listOf(theme, "drifts").length || hasCanvas(theme) ? 2 : 1;
}

/** 画布非空才算（与 Core TrayThemeDocument.hasCanvas 一致）。 */
export function hasCanvas(theme) {
  const canvas = theme?.canvas;
  return object(canvas) && ["html", "css", "javascript"].some(key => typeof canvas[key] === "string" && canvas[key].trim().length > 0);
}

function localeMap(value, label, maxLength, problems, { required }) {
  if (value === undefined && !required) return;
  if (!object(value) || (required && !Object.keys(value).length)) { problems.push(`${label} 必须是非空的 {语言码: 文案} 对象`); return; }
  if (Object.keys(value).length > THEME_LIMITS.maxLocales) problems.push(`${label} 最多 ${THEME_LIMITS.maxLocales} 种语言`);
  for (const [key, text] of Object.entries(value)) {
    if (!LOCALE_PATTERN.test(key)) problems.push(`${label}.${key} 不是合法语言码`);
    if (typeof text !== "string" || (required && !text.trim())) problems.push(`${label}.${key} 必须是非空字符串`);
    else if ([...text].length > maxLength) problems.push(`${label}.${key} 超过 ${maxLength} 字符`);
  }
}

/**
 * 校验主题包的 theme.notchany.json。
 * @param {Buffer} bytes 文件字节
 * @param {string} packageID owner/slug
 * @param {object} [manifest] 同目录 manifest.json（用于版本一致性）
 * @returns {{ problems: string[], envelope?: object }}
 */
export function themeContractProblems(bytes, packageID, manifest) {
  const problems = [];
  if (!Buffer.isBuffer(bytes)) return { problems: ["主题文件不可读"] };
  if (bytes.length > THEME_LIMITS.maxEnvelopeBytes) problems.push(`主题文件超过 ${THEME_LIMITS.maxEnvelopeBytes / 1024 / 1024} MiB`);
  let envelope;
  try { envelope = JSON.parse(bytes.toString("utf8")); } catch (error) { return { problems: [...problems, `不是合法 JSON：${error.message}`] }; }
  if (!object(envelope) || !object(envelope.theme) || !object(envelope.assets)) return { problems: [...problems, "封套必须是 {notchany_theme, theme, assets} 对象"] };
  const extra = Object.keys(envelope).filter(key => !["notchany_theme", "theme", "assets"].includes(key));
  if (extra.length) problems.push(`封套不允许的字段：${extra.join(", ")}`);
  const theme = envelope.theme;
  const version = envelope.notchany_theme;
  const required = requiredThemeEnvelopeVersion(theme);
  if (!Number.isInteger(version) || version < 1 || version > THEME_ENVELOPE_VERSION) problems.push(`notchany_theme 必须为 1–${THEME_ENVELOPE_VERSION}`);
  else if (version < required) problems.push(`用到漂落物、脚本画布、节日窗口、外形动效、揭幕、角色、精灵图或飞越经由点的主题须为封套 v${required}`);

  if (utf8(JSON.stringify(theme)) > THEME_LIMITS.maxDocumentBytes) problems.push(`主题 JSON 超过 ${THEME_LIMITS.maxDocumentBytes / 1024} KiB`);
  if (theme.schema_version !== 1) problems.push("theme.schema_version 必须为 1");
  const expectedID = marketThemeID(packageID);
  if (typeof theme.id !== "string" || !ID_PATTERN.test(theme.id)) problems.push("theme.id 不合法");
  else if (theme.id !== expectedID) problems.push(`theme.id 必须为 ${expectedID}（发布向导会自动改写）`);
  if (typeof theme.version !== "string" || !VERSION_PATTERN.test(theme.version)) problems.push("theme.version 必须是 x.y.z");
  else if (manifest?.version && theme.version !== manifest.version) problems.push(`theme.version（${theme.version}）须与 manifest.version（${manifest.version}）一致`);
  localeMap(theme.names, "theme.names", THEME_LIMITS.maxNameLength, problems, { required: true });
  localeMap(theme.descriptions, "theme.descriptions", THEME_LIMITS.maxDescriptionLength, problems, { required: false });
  if (typeof theme.default_locale !== "string" || !LOCALE_PATTERN.test(theme.default_locale)) problems.push("theme.default_locale 必须是合法语言码");
  else if (object(theme.names) && !(theme.default_locale in theme.names)) problems.push("theme.names 缺少主语言的名称");
  if (theme.weather !== undefined && theme.weather !== null && !WEATHER.has(theme.weather)) problems.push("theme.weather 不是已知天气");

  const list = (key, max) => {
    const value = theme[key];
    if (value === undefined) return [];
    if (!Array.isArray(value)) { problems.push(`theme.${key} 必须是数组`); return []; }
    if (value.length > max) problems.push(`theme.${key} 最多 ${max} 项`);
    const ids = value.map(item => item?.id);
    if (ids.some(id => typeof id !== "string" || !ITEM_ID_PATTERN.test(id))) problems.push(`theme.${key} 的 id 不合法`);
    if (new Set(ids).size !== ids.length) problems.push(`theme.${key} 的 id 重复`);
    return value;
  };
  list("decorations", THEME_LIMITS.maxDecorations);
  const bursts = list("bursts", THEME_LIMITS.maxBursts);
  list("drifts", THEME_LIMITS.maxDrifts);
  const actors = list("actors", THEME_LIMITS.maxActors);

  // 飞越经由点与帧率
  for (const burst of bursts) {
    if (!object(burst)) continue;
    if (burst.via !== undefined && (!Array.isArray(burst.via) || burst.via.length > THEME_LIMITS.flybyMaxVia)) {
      problems.push(`theme.bursts 的 via 最多 ${THEME_LIMITS.flybyMaxVia} 个经由点`);
    }
    if (present(burst.fps) && !inRange(burst.fps, THEME_LIMITS.spriteFPS)) problems.push(`theme.bursts 的 fps 须在 ${THEME_LIMITS.spriteFPS.join("–")}`);
    // 挂线：挂点必填；松手进度与线宽在上限内（挂点只能用托盘锚点等语义由 App 校验）
    if (present(burst.tether)) {
      const tether = burst.tether;
      if (!object(tether) || !object(tether.anchor) || typeof tether.anchor.anchor !== "string"
        || (present(tether.release) && !inRange(tether.release, THEME_LIMITS.flybyTetherRelease))
        || (present(tether.width) && !inRange(tether.width, THEME_LIMITS.flybyTetherWidth))) {
        problems.push(`theme.bursts 的 tether 须有挂点 anchor，release 在 ${THEME_LIMITS.flybyTetherRelease.join("–")}，width 在 ${THEME_LIMITS.flybyTetherWidth.join("–")}`);
      }
    }
    if (present(burst.easing) && typeof burst.easing !== "string") problems.push("theme.bursts 的 easing 须是字符串");
    if (present(burst.trail) && typeof burst.trail !== "boolean") problems.push("theme.bursts 的 trail 须是 true / false");
  }

  // 外形节奏：弹簧时长与回弹
  if (present(theme.expand)) {
    const expand = theme.expand;
    if (!object(expand) || !Number.isInteger(expand.duration_ms) || !inRange(expand.duration_ms, THEME_LIMITS.expandDurationMS)
      || (present(expand.bounce) && !inRange(expand.bounce, [0, THEME_LIMITS.expandMaxBounce]))) {
      problems.push(`theme.expand 的 duration_ms 须在 ${THEME_LIMITS.expandDurationMS.join("–")}，bounce 须在 0–${THEME_LIMITS.expandMaxBounce}`);
    }
  }

  // 揭幕：方式必填；时长、延迟与柔边在上限内（跟随对象、画布接管等语义由 App 校验）
  if (present(theme.reveal)) {
    const reveal = theme.reveal;
    if (!object(reveal) || typeof reveal.preset !== "string" || !reveal.preset) problems.push("theme.reveal 必须是带 preset 的对象");
    else {
      if (present(reveal.duration_ms) && !(Number.isInteger(reveal.duration_ms) && inRange(reveal.duration_ms, THEME_LIMITS.revealDurationMS))) {
        problems.push(`theme.reveal.duration_ms 须在 ${THEME_LIMITS.revealDurationMS.join("–")}`);
      }
      if (present(reveal.delay_ms) && !(Number.isInteger(reveal.delay_ms) && inRange(reveal.delay_ms, [0, THEME_LIMITS.revealMaxDelayMS]))) {
        problems.push(`theme.reveal.delay_ms 须在 0–${THEME_LIMITS.revealMaxDelayMS}`);
      }
      if (present(reveal.softness) && !inRange(reveal.softness, THEME_LIMITS.revealSoftness)) {
        problems.push(`theme.reveal.softness 须在 ${THEME_LIMITS.revealSoftness.join("–")}`);
      }
    }
  }

  // 角色：素材与片段必填、高度在上限内（片段帧号、行为参数由 App 校验）
  for (const actor of actors) {
    if (!object(actor)) continue;
    if (typeof actor.asset !== "string" || !actor.asset || !object(actor.clips) || !inRange(actor.height, THEME_LIMITS.actorHeight)) {
      problems.push(`theme.actors 须有 asset 与 clips，height 须在 ${THEME_LIMITS.actorHeight.join("–")}`);
      break;
    }
  }
  if (theme.canvas !== undefined) {
    const canvas = theme.canvas;
    if (!object(canvas)) problems.push("theme.canvas 必须是对象");
    else {
      const total = ["html", "css", "javascript"].reduce((sum, key) => sum + (typeof canvas[key] === "string" ? utf8(canvas[key]) : 0), 0);
      if (total > THEME_LIMITS.maxCanvasBytes) problems.push(`脚本画布超过 ${THEME_LIMITS.maxCanvasBytes / 1024} KiB`);
    }
  }

  // 节日窗口：公历或农历，月 1–12，日 1–31 或 "last"（腊月最后一天）
  if (theme.occasions !== undefined) {
    if (!Array.isArray(theme.occasions) || theme.occasions.length > THEME_LIMITS.maxOccasions) {
      problems.push(`theme.occasions 最多 ${THEME_LIMITS.maxOccasions} 个`);
    } else {
      const point = value => object(value) && Number.isInteger(value.month) && value.month >= 1 && value.month <= 12
        && (value.day === "last" || (Number.isInteger(value.day) && value.day >= 1 && value.day <= 31));
      for (const occasion of theme.occasions) {
        if (!object(occasion) || !["gregorian", "chinese"].includes(occasion.calendar ?? "gregorian") || !point(occasion.from) || !point(occasion.to)) {
          problems.push("theme.occasions 的历法须为 gregorian / chinese，月份 1–12，日期 1–31 或 \"last\"");
          break;
        }
      }
    }
  }

  // 素材：声明与数据一一对应，PNG、边长与体积都在上限内。
  const declared = Array.isArray(theme.assets) ? theme.assets : null;
  if (!declared) problems.push("theme.assets 必须是数组");
  else {
    if (declared.length > THEME_LIMITS.maxAssets) problems.push(`素材最多 ${THEME_LIMITS.maxAssets} 张`);
    let total = 0;
    const seen = new Set();
    for (const asset of declared) {
      const id = asset?.id;
      if (typeof id !== "string" || !ITEM_ID_PATTERN.test(id) || seen.has(id)) { problems.push(`素材 id ${JSON.stringify(id)} 不合法或重复`); continue; }
      seen.add(id);
      if (asset.file !== `assets/${id}.png`) problems.push(`素材 ${id} 的 file 必须为 assets/${id}.png`);
      if (asset.scale !== undefined && (typeof asset.scale !== "number" || asset.scale < 1 || asset.scale > 3)) problems.push(`素材 ${id} 的 scale 须在 1–3`);
      // 精灵图：列 × 行 ≤ 64，count 不超过列 × 行（整除与单帧像素在读出 PNG 尺寸后再查）
      const sheet = present(asset.frames) ? asset.frames : null;
      if (sheet && (!object(sheet) || !Number.isInteger(sheet.columns) || !Number.isInteger(sheet.rows) || sheet.columns < 1 || sheet.rows < 1
        || sheet.columns * sheet.rows > THEME_LIMITS.maxSpriteFrames
        || (present(sheet.count) && !(Number.isInteger(sheet.count) && sheet.count >= 1 && sheet.count <= sheet.columns * sheet.rows)))) {
        problems.push(`素材 ${id} 的 frames 须为 1 列 1 行以上、最多 ${THEME_LIMITS.maxSpriteFrames} 帧，count 不超过列 × 行`);
      }
      const data = envelope.assets[id];
      if (typeof data !== "string" || data.length % 4 !== 0 || !BASE64_PATTERN.test(data)) { problems.push(`素材 ${id} 缺少或不是 base64`); continue; }
      const png = Buffer.from(data, "base64");
      total += png.length;
      if (png.length > THEME_LIMITS.maxAssetBytes) problems.push(`素材 ${id} 超过 ${THEME_LIMITS.maxAssetBytes / 1024} KiB`);
      try {
        const { width, height } = readPngDimensions(png);
        const fits = value => value >= THEME_LIMITS.minAssetPixels && value <= THEME_LIMITS.maxAssetPixels;
        if (!fits(width) || !fits(height)) problems.push(`素材 ${id} 边长须在 ${THEME_LIMITS.minAssetPixels}–${THEME_LIMITS.maxAssetPixels}px（现 ${width}×${height}）`);
        if (sheet && object(sheet) && Number.isInteger(sheet.columns) && Number.isInteger(sheet.rows) && sheet.columns >= 1 && sheet.rows >= 1) {
          const minimum = THEME_LIMITS.minSpriteFramePixels;
          if (width % sheet.columns || height % sheet.rows || width / sheet.columns < minimum || height / sheet.rows < minimum) {
            problems.push(`素材 ${id} 的 ${width}×${height}px 须能整除成 ${sheet.columns} 列 × ${sheet.rows} 行，每帧至少 ${minimum}px`);
          }
        }
      } catch (error) {
        problems.push(`素材 ${id} 不是 PNG：${error.message}`);
      }
    }
    if (total > THEME_LIMITS.maxTotalAssetBytes) problems.push(`素材合计超过 ${THEME_LIMITS.maxTotalAssetBytes / 1024 / 1024} MiB`);
    const undeclared = Object.keys(envelope.assets).filter(id => !seen.has(id));
    if (undeclared.length) problems.push(`assets 含未声明的素材：${undeclared.join(", ")}`);
  }
  return { problems, envelope };
}

/** 索引里披露的能力：带脚本画布的主题在商店与安装确认里要先看源码。 */
export function themeCapabilities(theme) {
  return {
    weather: WEATHER.has(theme?.weather) ? theme.weather : null,
    has_canvas: hasCanvas(theme),
    has_drifts: Array.isArray(theme?.drifts) && theme.drifts.length > 0,
    decoration_count: Array.isArray(theme?.decorations) ? theme.decorations.length : 0,
    burst_count: Array.isArray(theme?.bursts) ? theme.bursts.length : 0,
  };
}
