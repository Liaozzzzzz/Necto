import { render, screen } from "@testing-library/react";
import { HistoryPage } from "./HistoryPage";
import { makeDetail, makeEvent } from "../test/fixtures";

function renderDetail(detail: ReturnType<typeof makeDetail>) {
  const noop = () => undefined;
  return render(
    <HistoryPage
      history={[detail]}
      selectedId={detail.id}
      detail={detail}
      detailLoading={false}
      loading={false}
      query=""
      pinnedOnly={false}
      busy={null}
      hasMore={false}
      loadingMore={false}
      onQueryChange={noop}
      onPinnedOnlyChange={noop}
      onSelect={noop}
      onApply={noop}
      onTogglePin={noop}
      onDelete={noop}
      onClear={async () => undefined}
      onCapture={noop}
      onLoadMore={noop}
    />,
  );
}

describe("HistoryPage rich previews", () => {
  it("renders a PNG preview from the on-demand event content", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a3", kind: 3, preview: "" });
    const detail = makeDetail({ ...event, text: "", content_base64: "iVBORw0KGgo=" });
    renderDetail(detail);
    const image = screen.getByRole("img", { name: "剪贴板图片预览" });
    expect(image).toHaveAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
  });

  it("renders HTML only inside a scriptless, CSP-restricted sandbox", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a4", kind: 1, preview: "" });
    const detail = makeDetail({ ...event, text: "", content_base64: "PHA+aGVsbG8gPGI+cmljaDwvYj48L3A+" });
    renderDetail(detail);
    const frame = screen.getByTitle("HTML 剪贴板预览");
    expect(frame).toHaveAttribute("sandbox", "");
    expect(frame.getAttribute("srcdoc")).toContain("hello <b>rich</b>");
    expect(frame.getAttribute("srcdoc")).toContain("default-src 'none'");
  });

  it("shows RTF source text when available", () => {
    const event = makeEvent({ id: "019b3dc0-0000-7000-8000-0000000000a5", kind: 2, preview: "" });
    const detail = makeDetail({ ...event, text: "", content_base64: "e1xydGYxIGhlbGxvfQ==" });
    renderDetail(detail);
    expect(screen.getByText("{\\rtf1 hello}")).toBeInTheDocument();
  });
});
