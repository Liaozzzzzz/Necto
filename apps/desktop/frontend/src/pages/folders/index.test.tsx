import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FoldersPage } from '@/pages/folders';
import type { DesktopFileVersion, DesktopFolder } from '@/lib/types';

const folders: DesktopFolder[] = [
  {
    folder_id: '0123456789abcdef0123456789abcdef',
    name: 'Notes',
    path: '/Users/me/Notes',
    mode: 'sync',
    role: 'sync',
    file_count: 3,
    sync_bytes: 2048,
    peer_count: 0,
  },
];

const versions: DesktopFileVersion[] = [
  {
    id: 'v-1',
    path: 'docs/a.txt',
    size_bytes: 12,
    hash: 'ab'.repeat(32),
    reason: 'overwritten',
    created_at_ms: 1_766_000_000_000,
    trashed: false,
    expires_at_ms: 0,
    restored_at_ms: 0,
  },
];

function installBridge() {
  const GetFolders = vi.fn(async () => folders);
  const GetFolderVersions = vi.fn(async (_name: string, _path: string, _trash: boolean) => versions);
  const SyncFoldersNow = vi.fn(async () => undefined);
  const RestoreFolderVersion = vi.fn(async () => '/Users/me/Notes/docs/a.txt');
  const PurgeFolderVersion = vi.fn(async () => undefined);
  Object.defineProperty(window, 'go', {
    configurable: true,
    value: {
      main: { DesktopApp: { GetFolders, GetFolderVersions, SyncFoldersNow, RestoreFolderVersion, PurgeFolderVersion } },
    },
  });
  return { GetFolders, GetFolderVersions, SyncFoldersNow, RestoreFolderVersion, PurgeFolderVersion };
}

afterEach(() => {
  Reflect.deleteProperty(window, 'go');
});

test('lists folders, loads versions and restores one', async () => {
  const bridge = installBridge();
  const toast = vi.fn();
  render(<FoldersPage onToast={toast} />);
  expect(await screen.findByText('Notes')).toBeInTheDocument();
  expect(screen.getByText('双向同步')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '版本历史' }));
  expect(await screen.findByText('docs/a.txt')).toBeInTheDocument();
  expect(screen.getByText('覆盖前备份')).toBeInTheDocument();
  expect(bridge.GetFolderVersions).toHaveBeenCalledWith('Notes', '', false, 100);
  await userEvent.click(screen.getByRole('button', { name: '恢复' }));
  await waitFor(() => expect(bridge.RestoreFolderVersion).toHaveBeenCalledWith('v-1'));
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('已恢复'), 'success');
  await userEvent.click(screen.getByRole('button', { name: '立即同步' }));
  await waitFor(() => expect(bridge.SyncFoldersNow).toHaveBeenCalled());
});

test('shows config guidance when no folders are configured', async () => {
  installBridge();
  (window.go!.main!.DesktopApp as unknown as { GetFolders: () => Promise<DesktopFolder[]> }).GetFolders = vi.fn(
    async () => [],
  );
  render(<FoldersPage onToast={vi.fn()} />);
  expect(await screen.findByText(/还没有配置文件夹/)).toBeInTheDocument();
});

test('purges a version only after the in-app confirmation dialog', async () => {
  const bridge = installBridge();
  const toast = vi.fn();
  render(<FoldersPage onToast={toast} />);
  await screen.findByText('Notes');
  await userEvent.click(screen.getByRole('button', { name: '版本历史' }));
  await screen.findByText('docs/a.txt');

  await userEvent.click(screen.getByRole('button', { name: '彻底删除' }));
  const dialog = screen.getByRole('dialog', { name: '彻底删除这个本地版本？' });
  expect(dialog).toHaveTextContent('docs/a.txt');
  expect(bridge.PurgeFolderVersion).not.toHaveBeenCalled();

  await userEvent.click(within(dialog).getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog', { name: '彻底删除这个本地版本？' })).not.toBeInTheDocument();
  expect(bridge.PurgeFolderVersion).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole('button', { name: '彻底删除' }));
  const confirmed = screen.getByRole('dialog', { name: '彻底删除这个本地版本？' });
  await userEvent.click(within(confirmed).getByRole('button', { name: '彻底删除' }));
  await waitFor(() => expect(bridge.PurgeFolderVersion).toHaveBeenCalledWith('v-1'));
  expect(toast).toHaveBeenCalledWith('已彻底删除这个本地版本。', 'success');
});
