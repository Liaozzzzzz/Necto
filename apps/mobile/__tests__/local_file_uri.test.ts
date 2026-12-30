import {nectoNative} from '@/services/native';
import {resolveLocalFileUri} from '@/services/local-file-uri';

jest.mock('@/services/native', () => ({
  nectoNative: {resolveLocalFileUri: jest.fn()},
}));

const resolveNative = nectoNative?.resolveLocalFileUri as jest.Mock;

beforeEach(() => {
  resolveNative.mockReset();
});

test('relative saved paths use the native scoped-storage resolver', async () => {
  resolveNative.mockResolvedValue('content://media/external/downloads/7');

  await expect(
    resolveLocalFileUri(' Downloads/Necto/photo.jpg '),
  ).resolves.toBe('content://media/external/downloads/7');
  expect(resolveNative).toHaveBeenCalledWith('Downloads/Necto/photo.jpg');
});

test('existing URIs are returned without another native lookup', async () => {
  await expect(
    resolveLocalFileUri('content://media/external/downloads/7'),
  ).resolves.toBe('content://media/external/downloads/7');
  await expect(
    resolveLocalFileUri('file:///storage/emulated/0/Download/Necto/photo.jpg'),
  ).resolves.toBe('file:///storage/emulated/0/Download/Necto/photo.jpg');
  expect(resolveNative).not.toHaveBeenCalled();
});

test('absolute paths still resolve after a native resolver failure', async () => {
  resolveNative.mockRejectedValue(new Error('file is unavailable'));

  await expect(
    resolveLocalFileUri('/storage/emulated/0/Download/Necto/photo.jpg'),
  ).resolves.toBe('file:///storage/emulated/0/Download/Necto/photo.jpg');
});

test('missing or unresolved relative paths return null', async () => {
  resolveNative.mockResolvedValue(null);

  await expect(
    resolveLocalFileUri('Downloads/Necto/photo.jpg'),
  ).resolves.toBeNull();
  await expect(resolveLocalFileUri('   ')).resolves.toBeNull();
});
