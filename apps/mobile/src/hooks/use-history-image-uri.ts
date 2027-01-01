import { useEffect, useState } from 'react';
import type { HistoryEntry } from '@/services/serialization';
import { resolveLocalFileUri } from '@/services/local-file-uri';
import { contentCategoryOf } from '@/utils';

/**
 * Resolve the preview source for an image history entry. Clipboard PNGs are
 * already in memory and use a data URI. Image files use their readable local
 * file URI, including MediaStore-backed downloads on Android 10+.
 */
export function useHistoryImageUri(entry: HistoryEntry | undefined): string | null {
  const isImage = entry ? contentCategoryOf(entry) === 'image' : false;
  const payload = isImage ? entry?.payloadBase64 : undefined;
  const inlineUri = payload ? `data:image/png;base64,${payload}` : null;
  const path = isImage && entry?.kind === 'file' ? entry.path?.trim() || null : null;
  const [resolved, setResolved] = useState<{
    path: string;
    uri: string | null;
  } | null>(null);

  useEffect(() => {
    if (inlineUri || !path) return;
    let cancelled = false;
    void (async () => {
      try {
        const uri = await resolveLocalFileUri(path);
        if (!cancelled) setResolved({ path, uri });
      } catch {
        if (!cancelled) setResolved({ path, uri: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [inlineUri, path]);

  if (inlineUri) return inlineUri;
  if (!path || resolved?.path !== path) return null;
  return resolved.uri;
}
