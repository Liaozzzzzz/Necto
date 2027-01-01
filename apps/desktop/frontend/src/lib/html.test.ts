import { formatHtmlSource } from "@/lib/html";

describe("formatHtmlSource", () => {
  it("indents nested markup while keeping inline content together", () => {
    expect(formatHtmlSource('<div><p>Hello <b>world</b></p><br><img src="x.png"></div>')).toBe([
      "<div>",
      "  <p>",
      "    Hello <b>world</b>",
      "  </p>",
      "  <br>",
      '  <img src="x.png">',
      "</div>",
    ].join("\n"));
  });

  it("preserves raw style text, comments and quoted angle brackets", () => {
    const formatted = formatHtmlSource(
      '<!DOCTYPE html><style>.a{color:red}</style><div data-x="a>b"><!-- note --><span>hi</span></div>',
    );
    expect(formatted).toContain("<!DOCTYPE html>");
    expect(formatted).toContain("<style>\n  .a{color:red}\n</style>");
    expect(formatted).toContain('\n<div data-x="a>b">\n');
    expect(formatted).toContain("  <!-- note -->");
    expect(formatted).toContain("  <span>hi</span>");
  });

  it("treats a bare less-than sign as text and leaves empty input alone", () => {
    expect(formatHtmlSource("<p>1 < 2</p>")).toBe("<p>\n  1 < 2\n</p>");
    expect(formatHtmlSource("   ")).toBe("");
  });
});
