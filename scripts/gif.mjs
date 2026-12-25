// 预览动图 preview.gif：动作 / 小组件与托盘主题共用，可选，只放包根目录、不分语言，商店与 App 详情首屏展示。
// 规则与 App、官网是同一份契约，三处须同改；只读文件头，不解码帧。
export const PREVIEW_GIF_FILE = "preview.gif";
export const MAX_PREVIEW_GIF_BYTES = 4 * 1024 * 1024;
export const PREVIEW_GIF_SIDE_PIXELS = Object.freeze([64, 1600]);

const GIF_SIGNATURES = new Set(["GIF87a", "GIF89a"]);

/** 逻辑屏幕宽高：偏移 6、8 处的小端 uint16。 */
export function readGifDimensions(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 10) {
    throw new Error("GIF 文件不完整");
  }
  if (!GIF_SIGNATURES.has(bytes.toString("latin1", 0, 6))) {
    throw new Error("文件签名不是 GIF87a/GIF89a");
  }
  return {
    width: bytes.readUInt16LE(6),
    height: bytes.readUInt16LE(8),
  };
}

/** preview.gif 的违规描述（不带文件名，由调用方加前缀）；合规返回空数组。 */
export function previewGifProblems(bytes) {
  const problems = [];
  if (bytes.length > MAX_PREVIEW_GIF_BYTES) {
    problems.push(`超过 ${MAX_PREVIEW_GIF_BYTES / 1024 / 1024}MB（现 ${bytes.length} 字节）`);
  }
  try {
    const { width, height } = readGifDimensions(bytes);
    const [min, max] = PREVIEW_GIF_SIDE_PIXELS;
    if ([width, height].some(side => side < min || side > max)) {
      problems.push(`宽高必须在 ${min}–${max}px（现 ${width}×${height}）`);
    }
  } catch (error) {
    problems.push(`无效：${error.message}`);
  }
  return problems;
}
