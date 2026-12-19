import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { requiredThemeEnvelopeVersion } from "../scripts/theme-contract.mjs";
import { marketThemeID } from "../scripts/kinds.mjs";

export const png = readFileSync(resolve("tests/fixtures/icon.png"));

/** 合规的主题封套（素材用测试图标），overrides.theme 覆盖文档字段、overrides.assets 追加素材、overrides.version 指定封套版本。 */
export function themeEnvelope(packageID = "alice/lanterns", overrides = {}) {
  const theme = {
    schema_version: 1,
    id: marketThemeID(packageID),
    version: "1.0.0",
    names: { "zh-Hans": "灯笼", en: "Lanterns" },
    default_locale: "zh-Hans",
    assets: [{ id: "lantern", file: "assets/lantern.png", scale: 3 }],
    decorations: [{ id: "lantern", asset: "lantern", anchor: "band.left_inner", mirror_pair: true }],
    ...overrides.theme,
  };
  return { notchany_theme: overrides.version ?? requiredThemeEnvelopeVersion(theme), theme, assets: { lantern: png.toString("base64"), ...overrides.assets } };
}

