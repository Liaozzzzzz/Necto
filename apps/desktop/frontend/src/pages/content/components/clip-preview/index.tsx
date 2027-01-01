import { useMemo } from "react";
import { formatBytes } from "@/lib/format";
import { formatHtmlSource } from "@/lib/html";
import { taskCategoryForClip } from "@/lib/tasks";
import type { HistoryDetail } from "@/lib/types";
import { useTranslation } from "react-i18next";

function decodeBase64Text(value: string): string {
  try {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

/**
 * Wraps untrusted clipboard HTML for the sandboxed preview iframe below.
 * Clipboard-derived markup must never reach a privileged JS context, because
 * the Wails binding surface exposes the whole app API to whatever runs inside
 * the WebView.
 */
function htmlPreviewDocument(html: string): string {
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
  return `<meta http-equiv="Content-Security-Policy" content="${csp}">${html}`;
}

/** Type-specific clipboard rendering; the surrounding detail layout is shared. */
export function ClipPreview({detail}: {detail: HistoryDetail}) {
  const { t: tr } = useTranslation();
  const htmlContent = detail.kind === 1 && detail.content_base64
    ? decodeBase64Text(detail.content_base64)
    : "";
  const htmlSource = useMemo(() => formatHtmlSource(htmlContent), [htmlContent]);
  const rtfContent = detail.kind === 2 && detail.content_base64
    ? decodeBase64Text(detail.content_base64)
    : "";

  if (detail.kind === 3 && detail.content_base64) {
    return (
      <img
        src={`data:image/png;base64,${detail.content_base64}`}
        alt={tr("pages-history-page:clipboard-image-preview")}
        className="mt-4 max-h-[320px] w-full rounded-[16px] border border-line/70 bg-paper object-contain"
      />
    );
  }
  if (detail.kind === 1 && detail.content_base64) {
    return (
      <>
        {/* I8: sandbox="" (no scripts, no same-origin, no top navigation, no
            form submission) plus the CSP injected by htmlPreviewDocument is the
            only thing keeping hostile clipboard HTML away from the bound Wails
            API. Never add allow-scripts or allow-same-origin here, and never
            render clipboard HTML outside this iframe. */}
        <iframe
          title={tr("pages-history-page:web-content-preview")}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={htmlPreviewDocument(htmlContent)}
          scrolling="auto"
          className="mt-4 block h-[320px] max-h-[320px] w-full overflow-y-auto rounded-[16px] border border-line/70 bg-white"
        />
        <details className="mt-2 text-body text-muted">
          <summary className="cursor-pointer">{tr("pages-history-page:view-page-source")}</summary>
          <pre className="mt-2 max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line/70 bg-paper p-3 font-mono text-caption">
            {htmlSource}
          </pre>
        </details>
      </>
    );
  }
  if (taskCategoryForClip(detail) === "color") {
    const value = detail.text?.trim() || detail.preview.trim();
    return (
      <div className="mt-4 flex items-center gap-4 rounded-[16px] border border-line/70 bg-paper p-4">
        <span
          data-testid="clip-detail-color-swatch"
          aria-hidden="true"
          className="block size-[84px] shrink-0 rounded-[20px] border border-line"
          style={{backgroundColor: value}}
        />
        <code className="min-w-0 break-all font-mono text-subheading font-semibold text-ink">
          {value}
        </code>
      </div>
    );
  }
  if (detail.kind === 4 && detail.files?.length) {
    return (
      <ul
        className="mt-4 space-y-1.5 rounded-[16px] border border-line/70 bg-paper p-3"
        aria-label={tr("common:file-list")}
      >
        {detail.files.map((file, index) => (
          <li
            key={`${file.name}-${index}`}
            className="flex items-center justify-between gap-3 text-body"
          >
            <span className="min-w-0 truncate text-ink-soft">{file.name}</span>
            <span className="shrink-0 text-caption text-faint">
              {formatBytes(file.size)}{" "}
              {file.available
                ? tr("pages-history-page:downloaded-you-can-put-it-back-on-the-clipboard")
                : tr("pages-history-page:file-not-downloaded-yet")}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  const fallbackText =
    detail.kind === 2 && rtfContent ? rtfContent : detail.text || detail.preview;
  if (!fallbackText) {
    return (
      <div className="mt-4 rounded-[16px] border border-dashed border-line/70 bg-paper px-4 py-8 text-center text-body text-muted">
        {tr("content-detail:preview-unavailable")}
      </div>
    );
  }
  return (
    <pre className="mt-4 max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-[16px] border border-line/70 bg-paper p-4 font-sans text-body leading-[1.8] text-ink-soft">
      {fallbackText}
    </pre>
  );
}
