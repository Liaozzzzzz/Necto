import {Platform, Share} from 'react-native';
import {nectoNative} from '@/services/native';
import {t} from '@/i18n';

/**
 * Opens the platform share sheet for a file saved in local history. Android
 * builds expose a FileProvider-backed native method; iOS uses React Native's
 * system share bridge with the file URL directly.
 */
export async function shareLocalFile(path: string): Promise<void> {
  const target = path.trim();
  if (!target) {
    throw new Error(
      t('pages-history:components.content-row.index.file-not-available-for-sharing'),
    );
  }

  if (nectoNative?.shareFile) {
    await nectoNative.shareFile(target, t('common:share'));
    return;
  }

  if (Platform.OS === 'ios') {
    await Share.share({
      url: target.startsWith('file://') ? target : `file://${target}`,
      title: t('common:share'),
    });
    return;
  }

  throw new Error(
    t('common:this-feature-isnt-available-yet-update-necto'),
  );
}
