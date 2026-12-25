// 托盘主题包的结构与上限：与 App Core 的 TrayThemeLimits / TrayThemeExportEnvelope 保持一致。
// 只校验数据形状、身份、素材与总量；锚点、预设等语义由 App 的 TrayThemeValidator 在安装与应用时再校验一遍
// （未知关键字在 App 里报「需要更新」而不是被静默改义）。不执行包内任何脚本。
import { readPngDimensions } from "./png.mjs";
import { marketThemeID } from "./kinds.mjs";

export const THEME_LIMITS = Object.freeze({
  maxEnvelopeBytes: 4 * 1024 * 1024,
  // 不含脚本画布（画布源码另计 maxCanvasBytes），与 App 2026-12-24 起的口径一致
  maxDocumentBytes: 64 * 1024,
  maxAssets: 16,
  minAssetPixels: 4,
  maxAssetPixels: 512,
  maxAssetBytes: 256 * 1024,
  maxTotalAssetBytes: 2 * 1024 * 1024,
  maxDecorations: 24,
  maxCanvasBytes: 256 * 1024,
  maxNameLength: 40,
  maxDescriptionLength: 200,
  maxLocales: 12,
  maxOccasions: 4,
  maxActors: 2,
  maxSpriteFrames: 64,
  minSpriteFramePixels: 8,
  spriteFPS: [1, 24],
  expandDurationMS: [350, 1000],
  expandMaxBounce: 0.3,
  actorHeight: [12, 48],
  // 积木化（schema 2 · 封套 v5，2026-12-22）：装饰的动画轨道、一次性装饰、粒子发射器
  maxEmitters: 12,
  maxTracksPerDecoration: 8,
  maxKeysPerTrack: 16,
  maxPathPoints: 7,
  maxShowDurationMS: 10000,
  tetherRelease: [0.05, 1],
  tetherWidth: [0.5, 4],
});
/**
 * 封套版本：积木化之后最低 v5（旧主题须按新形状重做）；v6 = 文档连同脚本画布超过 64 KiB。
 * 画布从文档体积里拆出来单算后才会出现：App 1.0.32 及更早仍按混算校验、装上也通不过，升版让它们在下载前就明确拒绝。
 * v7 = 脚本画布声明了要读的本主题素材（canvas.assets，经 notchany-asset:// 读取），旧版本加载不出这些图。
 */
export const THEME_MIN_ENVELOPE_VERSION = 5;
export const THEME_ENVELOPE_VERSION = 7;
export const THEME_SCHEMA_VERSION = 2;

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
 * 主题需要的封套版本（与 Core requiredVersion 一致）：schema 2 的主题至少是 v5——
 * 旧版 App 不认识轨道、一次性装饰与发射器，会把它们静默丢掉，所以整体升版让旧版拒绝；
 * 文档连同脚本画布超过 64 KiB 时是 v6。App 按 Swift 编码计（转义斜杠，字节只多不少）：这里判 v6 时 App 必然也写了 v6，不会误拒。
 * 画布声明了素材（canvas.assets 非空）时是 v7。
 */
export function requiredThemeEnvelopeVersion(theme) {
  if (canvasAssets(theme).length) return 7;
  return utf8(JSON.stringify(theme ?? {})) > THEME_LIMITS.maxDocumentBytes ? 6 : THEME_MIN_ENVELOPE_VERSION;
}

/** 画布声明要读的素材（canvas.assets）；不是数组时当作没有（形状问题由校验另报）。 */
const canvasAssets = theme => (object(theme?.canvas) && Array.isArray(theme.canvas.assets) ? theme.canvas.assets : []);

/** schema 1 留下的键：App 不再解读（校验报 obsolete_key），这里直接拒绝并给出改法。 */
function obsoleteKeyProblems(theme, problems) {
  if (present(theme?.bursts)) problems.push("theme.bursts 是旧格式（一次性节目）：改用 emitters（粒子发射器，模板 emitter.fireworks / confetti / sparkle）或一次性装饰（decorations[].once + tracks，模板 motion.flyby）");
  if (present(theme?.drifts)) problems.push("theme.drifts 是旧格式（漂落物）：改用带 landing 的 emitters（模板 emitter.petals / red_packets）");
  for (const decoration of listOf(theme, "decorations")) {
    if (!object(decoration)) continue;
    if (present(decoration.entrance) || present(decoration.idle)) {
      problems.push(`theme.decorations.${decoration.id} 的 entrance / idle 是旧格式：改用 tracks（模板 entrance.* / idle.*）`);
    }
    if (object(decoration.glow) && present(decoration.glow.pulse)) {
      problems.push(`theme.decorations.${decoration.id} 的 glow.pulse 是旧格式：改用 property 为 glow 的轨道`);
    }
  }
  for (const actor of listOf(theme, "actors")) {
    if (object(actor) && present(actor.behavior)) problems.push(`theme.actors.${actor.id} 的 behavior 是旧格式：改用 locomotion 与 reactions`);
  }
}

/** 关键帧：[时刻毫秒, 值] 或 [时刻毫秒, 值, "缓动"]，时刻在 0–10 秒内（递增、值域等语义由 App 校验）。 */
const validKey = key => Array.isArray(key) && (key.length === 2 || key.length === 3)
  && typeof key[0] === "number" && Number.isFinite(key[0]) && key[0] >= 0 && key[0] <= THEME_LIMITS.maxShowDurationMS
  && typeof key[1] === "number" && Number.isFinite(key[1]) && (key.length === 2 || typeof key[2] === "string");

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
  if (!Number.isInteger(version) || version < THEME_MIN_ENVELOPE_VERSION || version > THEME_ENVELOPE_VERSION) {
    problems.push(`notchany_theme 必须为 ${THEME_MIN_ENVELOPE_VERSION}–${THEME_ENVELOPE_VERSION}（旧版主题请在新版 App 里按积木形状重做后再发布）`);
  } else if (version < requiredThemeEnvelopeVersion(theme)) {
    const required = requiredThemeEnvelopeVersion(theme);
    const reason = required === 7 ? "脚本画布声明了素材（canvas.assets）的主题" : `文档连同脚本画布超过 ${THEME_LIMITS.maxDocumentBytes / 1024} KiB 的主题`;
    problems.push(`${reason}须为封套 v${required}（用新版 App 重新发布）`);
  }

  const { canvas: _canvas, ...withoutCanvas } = theme;
  if (utf8(JSON.stringify(withoutCanvas)) > THEME_LIMITS.maxDocumentBytes) problems.push(`主题 JSON（不含脚本画布）超过 ${THEME_LIMITS.maxDocumentBytes / 1024} KiB`);
  if (theme.schema_version !== THEME_SCHEMA_VERSION) problems.push(`theme.schema_version 必须为 ${THEME_SCHEMA_VERSION}`);
  obsoleteKeyProblems(theme, problems);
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
  const decorations = list("decorations", THEME_LIMITS.maxDecorations);
  const emitters = list("emitters", THEME_LIMITS.maxEmitters);
  const actors = list("actors", THEME_LIMITS.maxActors);

  // 装饰：动画轨道的条数与关键帧、路径点、挂线，一次性装饰须在 10 秒内播完（属性、缓动与幅度上限由 App 校验）
  for (const decoration of decorations) {
    if (!object(decoration)) continue;
    const label = `theme.decorations.${decoration.id}`;
    if (present(decoration.tracks)) {
      if (!Array.isArray(decoration.tracks) || decoration.tracks.length > THEME_LIMITS.maxTracksPerDecoration) {
        problems.push(`${label}.tracks 最多 ${THEME_LIMITS.maxTracksPerDecoration} 条`);
      } else {
        for (const track of decoration.tracks) {
          if (!object(track) || typeof track.property !== "string") { problems.push(`${label}.tracks 的每条轨道须有 property`); break; }
          if (present(track.keys) && (!Array.isArray(track.keys) || track.keys.length > THEME_LIMITS.maxKeysPerTrack || !track.keys.every(validKey))) {
            problems.push(`${label}.tracks 的 keys 最多 ${THEME_LIMITS.maxKeysPerTrack} 个，形如 [时刻毫秒(0–${THEME_LIMITS.maxShowDurationMS}), 值, "缓动"?]`);
          }
          if (present(track.to) && (!Array.isArray(track.to) || track.to.length > THEME_LIMITS.maxPathPoints)) {
            problems.push(`${label}.tracks 的路径 to 最多 ${THEME_LIMITS.maxPathPoints} 个点`);
          }
          if (present(track.fps) && !inRange(track.fps, THEME_LIMITS.spriteFPS)) problems.push(`${label}.tracks 的 fps 须在 ${THEME_LIMITS.spriteFPS.join("–")}`);
          if (present(track.tether)) {
            const tether = track.tether;
            if (!object(tether) || !object(tether.anchor) || typeof tether.anchor.anchor !== "string"
              || (present(tether.release) && !inRange(tether.release, THEME_LIMITS.tetherRelease))
              || (present(tether.width) && !inRange(tether.width, THEME_LIMITS.tetherWidth))) {
              problems.push(`${label}.tracks 的 tether 须有挂点 anchor，release 在 ${THEME_LIMITS.tetherRelease.join("–")}，width 在 ${THEME_LIMITS.tetherWidth.join("–")}`);
            }
          }
        }
      }
    }
    if (present(decoration.once)) {
      const once = decoration.once;
      const start = present(once?.start_ms) ? once.start_ms : 0;
      if (!object(once) || !Number.isInteger(start) || start < 0 || !Number.isInteger(once.duration_ms) || once.duration_ms <= 0
        || start + once.duration_ms > THEME_LIMITS.maxShowDurationMS || typeof once.repeat !== "string") {
        problems.push(`${label}.once 须有 duration_ms 与 repeat，并在展开后 ${THEME_LIMITS.maxShowDurationMS / 1000} 秒内播完`);
      }
    }
  }

  // 粒子发射器：发射、外观与运动须是对象（数值上限、二级发射与预算由 App 校验）
  for (const emitter of emitters) {
    if (!object(emitter)) continue;
    if (!object(emitter.particle) || (present(emitter.emission) && !object(emitter.emission)) || (present(emitter.motion) && !object(emitter.motion))) {
      problems.push(`theme.emitters.${emitter.id} 须有 particle 对象，emission / motion 须是对象`);
    }
  }

  // 外形节奏：弹簧时长与回弹
  if (present(theme.expand)) {
    const expand = theme.expand;
    if (!object(expand) || !Number.isInteger(expand.duration_ms) || !inRange(expand.duration_ms, THEME_LIMITS.expandDurationMS)
      || (present(expand.bounce) && !inRange(expand.bounce, [0, THEME_LIMITS.expandMaxBounce]))) {
      problems.push(`theme.expand 的 duration_ms 须在 ${THEME_LIMITS.expandDurationMS.join("–")}，bounce 须在 0–${THEME_LIMITS.expandMaxBounce}`);
    }
  }

  // 揭幕（reveal）2026-12-21 随 App 去掉：App 解码时忽略残留的这个键、不计入封套 v4，这里同样不校验、不计版本

  // 角色：素材与片段必填、高度在上限内（片段的帧号与引入帧 lead、移动方式与反应由 App 校验）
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
      // 画布要读的本主题素材：素材 id 的数组，都须在 theme.assets 里声明过、不重复（App 只供这几张）
      if (canvas.assets !== undefined) {
        const declaredIDs = new Set(listOf(theme, "assets").map(asset => asset?.id));
        if (!Array.isArray(canvas.assets)) problems.push("theme.canvas.assets 必须是素材 id 的数组");
        else {
          const seenIDs = new Set();
          for (const id of canvas.assets) {
            if (typeof id !== "string" || !declaredIDs.has(id)) problems.push(`theme.canvas.assets 里的 ${JSON.stringify(id)} 不是已声明的素材`);
            else if (seenIDs.has(id)) problems.push(`theme.canvas.assets 重复声明了 ${id}`);
            seenIDs.add(id);
          }
        }
      }
      // 画布开场时长：只用于预览时长与截图时刻，不设上限，须为非负整数毫秒
      if (canvas.show_duration_ms !== undefined && !(Number.isInteger(canvas.show_duration_ms) && canvas.show_duration_ms >= 0)) {
        problems.push("theme.canvas.show_duration_ms 须为非负整数（毫秒）");
      }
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

/** 索引里披露的能力：带脚本画布的主题在商店与安装确认里要先看源码。发射器只数顶层的（二级发射器 sub_only 不算）。 */
export function themeCapabilities(theme) {
  return {
    weather: WEATHER.has(theme?.weather) ? theme.weather : null,
    has_canvas: hasCanvas(theme),
    decoration_count: listOf(theme, "decorations").length,
    emitter_count: listOf(theme, "emitters").filter(emitter => !emitter?.sub_only).length,
    actor_count: listOf(theme, "actors").length,
  };
}
