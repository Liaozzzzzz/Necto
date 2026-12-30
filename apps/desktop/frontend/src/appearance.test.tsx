import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { AppPreferencesProvider, DEFAULT_PREFERENCES, loadPreferences } from "./preferences";
import { setActiveLocale, translate } from "./i18n";
import { SettingsPage } from "./pages/settings/SettingsPage";
import { makeSettings } from "./test/fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.lang = "";
  setActiveLocale("zh-CN");
});

function renderSettings(initial = DEFAULT_PREFERENCES) {
  return render(
    <AppPreferencesProvider initial={initial}>
      <SettingsPage settings={makeSettings()} onSave={vi.fn(async (input) => makeSettings(input))} />
    </AppPreferencesProvider>,
  );
}

describe("appearance preferences", () => {
  it("switches theme and language immediately and persists them per device", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderSettings();

    expect(document.documentElement.dataset.theme).toBe("pine");
    await user.click(screen.getByRole("tab", { name: "外观与语言" }));

    await user.click(screen.getByRole("radio", { name: "晴空" }));
    expect(document.documentElement.dataset.theme).toBe("blue");
    expect(loadPreferences()).toEqual({ theme: "blue", locale: "zh-CN" });

    await user.click(screen.getByRole("radio", { name: "English" }));
    expect(document.documentElement.lang).toBe("en-US");
    expect(loadPreferences()).toEqual({ theme: "blue", locale: "en-US" });
    expect(
      screen.getByRole("heading", { name: translate("en-US", "common:settings"), level: 1 }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: translate("en-US", "preferences:blue") }),
    ).toHaveAttribute("aria-checked", "true");
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain("Cannot update a component");

    await user.click(screen.getByRole("radio", { name: translate("en-US", "preferences:teal") }));
    expect(document.documentElement.dataset.theme).toBe("teal");
  });

  it("applies saved preferences on boot", () => {
    window.localStorage.setItem(
      "necto.appearance",
      JSON.stringify({ theme: "teal", locale: "en-US" }),
    );
    renderSettings(loadPreferences());

    expect(document.documentElement.dataset.theme).toBe("teal");
    expect(document.documentElement.lang).toBe("en-US");
    expect(
      screen.getByRole("heading", { name: translate("en-US", "common:settings"), level: 1 }),
    ).toBeInTheDocument();
  });

  it("ships six distinct light token presets", () => {
    const css = readFileSync(
      resolve(process.cwd(), "../../../packages/web-shared/src/tokens.css"),
      "utf8",
    );
    for (const id of ["pine", "blue", "teal", "violet", "cocoa", "yuzu"]) {
      if (id !== "pine") expect(css).toContain(`:root[data-theme="${id}"]`);
    }
    expect(css).toMatch(/--n-vermilion:\s*#b84a2c/);
    expect(css).toMatch(/--n-vermilion:\s*#3b72a4/);
    expect(css).toMatch(/--n-vermilion:\s*#0e8a80/);
    expect(css).toMatch(/--n-vermilion:\s*#6d55c0/);
    expect(css).toMatch(/--n-vermilion:\s*#855537/);
    expect(css).toMatch(/--n-vermilion:\s*#71651b/);
  });
});
