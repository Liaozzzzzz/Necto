import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE,
  getActiveLocale,
  i18n,
  setActiveLocale,
  t,
  translate,
} from "./index";

afterEach(() => setActiveLocale(DEFAULT_LOCALE));

describe("i18n", () => {
  it("resolves a semantic key from the Chinese and English catalogues", () => {
    expect(translate("zh-CN", "common:settings")).toBe("设置");
    expect(translate("en-US", "common:settings")).toBe("Settings");
    expect(translate("en-US", "missing.message.key")).toBe("missing.message.key");
  });

  it("resolves namespaced keys with dotted flat keys", () => {
    expect(translate("en-US", "common:cancel")).toBe("Cancel");
    expect(translate("zh-CN", "pages-settings:appearance-section.theme")).toBe("主题");
    expect(translate("en-US", "pages-settings:appearance-section.theme")).toBe("Theme");
  });

  it("uses i18next plural rules for English and Chinese", () => {
    expect(translate("en-US", "common:entries", { 0: 1, count: 1 })).toBe("1 entry");
    expect(translate("en-US", "common:entries", { 0: 2, count: 2 })).toBe("2 entries");
    expect(translate("zh-CN", "common:entries", { 0: 1, count: 1 })).toBe("1 条");
    expect(translate("zh-CN", "common:entries", { 0: 2, count: 2 })).toBe("2 条");
  });

  it("interpolates both positional arrays and named objects", () => {
    expect(translate("en-US", "lib:format.min", [5])).toBe("5 min");
    expect(
      translate("en-US", "sample.template {theme} {locale}", {
        theme: "Blue",
        locale: "English",
      }),
    ).toContain("Blue");
  });

  it("is initialized by i18next and follows the active locale", () => {
    expect(i18n.isInitialized).toBe(true);
    expect(getActiveLocale()).toBe("zh-CN");
    setActiveLocale("en-US");
    expect(i18n.language).toBe("en-US");
    expect(t("common:paused")).toBe("Paused");
  });
});
