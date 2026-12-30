import {translate} from '@/i18n';
import {nectoNative} from '@/services/native';
import {shareLocalFile} from '@/services/share';

jest.mock('@/services/native', () => ({
  nectoNative: {shareFile: jest.fn(async () => true)},
}));

const shareFile = nectoNative?.shareFile as jest.Mock;

beforeEach(() => {
  shareFile.mockClear();
});

test('shareLocalFile opens the native system share chooser for a saved file', async () => {
  await shareLocalFile('/Download/Necto/report.pdf');

  expect(shareFile).toHaveBeenCalledWith(
    '/Download/Necto/report.pdf',
    translate('zh-CN', 'common:share'),
  );
});

test('shareLocalFile rejects a missing file location before opening the share chooser', async () => {
  await expect(shareLocalFile('  ')).rejects.toThrow(
    '文件已不在本机保存位置，无法分享。',
  );
  expect(shareFile).not.toHaveBeenCalled();
});
