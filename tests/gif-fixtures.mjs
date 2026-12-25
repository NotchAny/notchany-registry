/**
 * 可解码的最小 GIF：逻辑屏幕 width×height、2 色全局调色板，每帧一张 1×1 图像，相邻帧黑白交替。
 * GIF89a 多帧时带 NETSCAPE2.0 循环与 100ms 帧延迟；size 在结尾块之后补零到指定字节数（解码器忽略结尾之后的字节）。
 */
export function gif({ width = 64, height = 64, frames = 1, version = "89a", size } = {}) {
  const screen = Buffer.alloc(7);
  screen.writeUInt16LE(width, 0);
  screen.writeUInt16LE(height, 2);
  screen[4] = 0x80; // 有全局调色板，2 色
  const parts = [Buffer.from(`GIF${version}`, "latin1"), screen, Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff, 0xff])];
  const animated = version === "89a" && frames > 1;
  if (animated) parts.push(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0", "latin1"), 0x03, 0x01, 0x00, 0x00, 0x00]));
  for (let frame = 0; frame < frames; frame++) {
    if (animated) parts.push(Buffer.from([0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00]));
    parts.push(Buffer.from([0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]));
    // LZW 最小码长 2：清除码、调色板索引 0 或 1、结束码，各 3 位
    parts.push(Buffer.from([0x02, 0x02, frame % 2 ? 0x4c : 0x44, 0x01, 0x00]));
  }
  parts.push(Buffer.from([0x3b]));
  const bytes = Buffer.concat(parts);
  return size === undefined ? bytes : Buffer.concat([bytes, Buffer.alloc(size - bytes.length)]);
}
