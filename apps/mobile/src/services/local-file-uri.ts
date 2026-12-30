import {nectoNative} from '@/services/native';

const URI_SCHEME = /^(?:content|file|data):/i;

/**
 * Turn a saved history file path into a URI that React Native's Image can
 * read. Android 10+ may only expose received files through MediaStore, so the
 * native module resolves scoped-storage paths first. Absolute paths remain a
 * safe fallback for platforms where the file is directly accessible.
 */
export async function resolveLocalFileUri(
  path: string,
): Promise<string | null> {
  const target = path.trim();
  if (!target) return null;
  if (URI_SCHEME.test(target)) return target;

  if (nectoNative?.resolveLocalFileUri) {
    try {
      const uri = await nectoNative.resolveLocalFileUri(target);
      if (uri) return uri;
    } catch {
      // Fall through so an accessible absolute path can still be previewed.
    }
  }

  return target.startsWith('/') ? `file://${target}` : null;
}
