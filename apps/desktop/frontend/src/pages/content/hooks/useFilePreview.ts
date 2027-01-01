import { useEffect, useState } from 'react';
import { desktop } from '@/lib/bridge';
import type { FileHistoryItem } from '@/lib/types';

/** On-demand image preview for a received file, addressed by its transfer id. */
export function useFilePreview(item: FileHistoryItem | null) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const id =
    item &&
    item.direction === 'in' &&
    item.receive_state === 'received' &&
    item.local_path &&
    (/^image\//i.test(item.mime ?? '') || /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i.test(item.local_path))
      ? item.transfer_id
      : null;

  useEffect(() => {
    let current = true;
    setFailed(false);
    if (!id) {
      setPreviewUrl(null);
      setLoading(false);
      return;
    }
    setPreviewUrl(null);
    setLoading(true);
    let request: Promise<string>;
    try {
      request = desktop.getLocalFilePreview(id);
    } catch {
      setLoading(false);
      return;
    }
    void request
      .then((url) => {
        if (current) setPreviewUrl(url || null);
      })
      .catch(() => {
        if (current) setPreviewUrl(null);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [id, item?.updated_at_ms]);

  return { previewUrl, loading, failed, setFailed };
}
