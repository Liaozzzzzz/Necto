import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  resolve(process.cwd(), "../../../packages/web-shared/src/tokens.css"),
  "utf8",
);

function definitions(): Set<string> {
  return new Set(Array.from(css.matchAll(/(--n-[a-z0-9-]+)\s*:/g), (match) => match[1]));
}

describe("shared design tokens", () => {
  it("ships all six themes plus the default aliases", () => {
    for (const theme of ["pine", "blue", "teal", "violet", "cocoa", "yuzu"]) {
      expect(css).toContain(`:root[data-theme="${theme}"]`);
    }
    expect(css).toContain("--n-color-bg-page: var(--n-paper)");
    expect(css).toContain("--n-color-text: var(--n-ink)");
    expect(css).toContain("--n-color-text-secondary: var(--n-ink-soft)");
    expect(css).toContain("--n-color-border: var(--n-line)");
  });

  it("provides semantic tokens for colors, type, layout, radius, elevation, motion, icons and stacking", () => {
    const names = definitions();
    const required = [
      "--n-color-primary",
      "--n-color-success",
      "--n-color-warning",
      "--n-color-error",
      "--n-color-info",
      "--n-color-bg-container",
      "--n-color-border-strong",
      "--n-color-fill-quaternary",
      "--n-font-size-caption",
      "--n-line-height-body",
      "--n-font-weight-semibold",
      "--n-space-4",
      "--n-layout-drawer-width",
      "--n-control-height",
      "--n-breakpoint-xxl",
      "--n-radius-2xl",
      "--n-shadow-md",
      "--n-shadow-focus",
      "--n-motion-duration-fast",
      "--n-motion-ease-in-out",
      "--n-icon-size-md",
      "--n-icon-stroke-width",
      "--n-z-index-modal",
      "--n-opacity-disabled",
    ];
    for (const name of required) expect(names.has(name), name).toBe(true);
  });

  it("never defines a font size below the 12px floor", () => {
    const sizes = Array.from(css.matchAll(/--n-font-size-[a-z]+:\s*(\d+(?:\.\d+)?)px/g)).map(
      (match) => Number(match[1]),
    );
    expect(sizes.length).toBeGreaterThanOrEqual(8);
    expect(Math.min(...sizes)).toBe(12);
  });

  it("only references tokens it defines", () => {
    const names = definitions();
    const refs = Array.from(css.matchAll(/var\((--n-[a-z0-9-]+)/g), (match) => match[1]);
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.filter((name) => !names.has(name))).toEqual([]);
  });
});
