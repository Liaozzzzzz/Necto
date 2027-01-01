import { useEffect, useMemo, useRef, useState } from 'react';
import { formatBytes } from '@/lib/format';
import { formatHtmlSource } from '@/lib/html';
import { taskCategoryForClip } from '@/lib/tasks';
import type { HistoryDetail } from '@/lib/types';
import { Empty } from '@/components/empty';
import { useTranslation } from 'react-i18next';

function decodeBase64Text(value: string): string {
  try {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

/**
 * Wraps untrusted clipboard HTML for the sandboxed preview iframe below.
 * Clipboard-derived markup must never reach a privileged JS context, because
 * the Wails binding surface exposes the whole app API to whatever runs inside
 * the WebView. Scripts stay disabled: the iframe's sandbox has no
 * `allow-scripts` and the CSP below keeps `default-src 'none'`.
 */
function htmlPreviewDocument(html: string): string {
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
  return `<meta http-equiv="Content-Security-Policy" content="${csp}">${html}`;
}

/** Type-specific clipboard rendering; the surrounding detail layout is shared. */
export function ClipPreview({ detail }: { detail: HistoryDetail }) {
  const { t: tr } = useTranslation();
  const htmlContent = detail.kind === 1 && detail.content_base64 ? decodeBase64Text(detail.content_base64) : '';
  const htmlSource = useMemo(() => formatHtmlSource(htmlContent), [htmlContent]);
  const rtfContent = detail.kind === 2 && detail.content_base64 ? decodeBase64Text(detail.content_base64) : '';
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [frameHeight, setFrameHeight] = useState<number | null>(null);

  // The preview heights by its content between a minimum and an unbounded
  // maximum. `allow-same-origin` (without `allow-scripts`) lets the parent
  // read the document's scrollHeight while the clipboard HTML still cannot
  // execute script or reach the Wails bridge.
  useEffect(() => {
    setFrameHeight(null);
    const frame = frameRef.current;
    if (!frame || detail.kind !== 1) return;
    let observer: ResizeObserver | null = null;
    let raf = 0;

    const measure = () => {
      const doc = frame.contentDocument;
      if (!doc?.documentElement) return;
      const height = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0);
      if (height > 0) setFrameHeight(Math.ceil(height));
    };

    const observe = () => {
      const doc = frame.contentDocument;
      if (doc?.documentElement && typeof ResizeObserver !== 'undefined') {
        observer?.disconnect();
        observer = new ResizeObserver(measure);
        observer.observe(doc.documentElement);
      }
      measure();
    };

    const onLoad = () => {
      raf = window.requestAnimationFrame(observe);
    };

    frame.addEventListener('load', onLoad);
    if (frame.contentDocument?.readyState === 'complete') observe();

    return () => {
      frame.removeEventListener('load', onLoad);
      observer?.disconnect();
      window.cancelAnimationFrame(raf);
    };
  }, [htmlContent, detail.kind]);

  if (detail.kind === 3 && detail.content_base64) {
    return (
      <img
        src={`data:image/png;base64,${detail.content_base64}`}
        alt={tr('pages-history-page:clipboard-image-preview')}
        className="mt-4 w-full rounded-[16px] border border-line/70 bg-paper object-contain"
      />
    );
  }
  if (detail.kind === 1 && detail.content_base64) {
    return (
      <>
        {/* I8: the frame keeps scripts, forms and top navigation disabled
            (sandbox has no allow-scripts; the CSP injected by
            htmlPreviewDocument keeps default-src 'none'). allow-same-origin is
            only there so the parent can read scrollHeight to size the preview;
            never add allow-scripts, and never render clipboard HTML outside
            this iframe. */}
        <iframe
          ref={frameRef}
          title={tr('pages-history-page:web-content-preview')}
          sandbox="allow-same-origin"
          referrerPolicy="no-referrer"
          srcDoc={htmlPreviewDocument(htmlContent)}
          scrolling="auto"
          style={frameHeight !== null ? { height: frameHeight } : undefined}
          className="mt-4 block min-h-[120px] w-full overflow-y-auto rounded-[16px] border border-line/70 bg-white"
        />
        <details className="mt-2 text-body text-muted">
          <summary className="cursor-pointer">{tr('pages-history-page:view-page-source')}</summary>
          <pre className="mt-2 min-h-[96px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line/70 bg-paper p-3 font-mono text-caption">
            {htmlSource}
          </pre>
        </details>
      </>
    );
  }
  if (taskCategoryForClip(detail) === 'color') {
    const value = detail.text?.trim() || detail.preview.trim();
    return (
      <div className="mt-4 flex items-center gap-4 rounded-[16px] border border-line/70 bg-paper p-4">
        <span
          data-testid="clip-detail-color-swatch"
          aria-hidden="true"
          className="block size-[84px] shrink-0 rounded-[20px] border border-line"
          style={{ backgroundColor: value }}
        />
        <code className="min-w-0 break-all font-mono text-subheading font-semibold text-ink">{value}</code>
      </div>
    );
  }
  if (detail.kind === 4 && detail.files?.length) {
    return (
      <ul
        className="mt-4 space-y-1.5 rounded-[16px] border border-line/70 bg-paper p-3"
        aria-label={tr('common:file-list')}
      >
        {detail.files.map((file, index) => (
          <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-3 text-body">
            <span className="min-w-0 truncate text-ink-soft">{file.name}</span>
            <span className="shrink-0 text-caption text-faint">
              {formatBytes(file.size)}{' '}
              {file.available
                ? tr('pages-history-page:downloaded-you-can-put-it-back-on-the-clipboard')
                : tr('pages-history-page:file-not-downloaded-yet')}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  const fallbackText = detail.kind === 2 && rtfContent ? rtfContent : detail.text || detail.preview;
  if (!fallbackText) {
    return (
      <Empty
        className="mt-4 rounded-[16px] border border-dashed border-line/70 bg-paper"
        illustration="content"
        description={tr('content-detail:preview-unavailable')}
      />
    );
  }
  return (
    <pre className="mt-4 min-h-[96px] overflow-auto whitespace-pre-wrap break-words rounded-[16px] border border-line/70 bg-paper p-4 font-sans text-body leading-[1.8] text-ink-soft">
      {fallbackText}
    </pre>
  );
}
