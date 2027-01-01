import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Sidebar } from '@/components/sidebar';
import { makeStatus } from '@/test/fixtures';

describe('Sidebar', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('lists the five information-architecture destinations', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();

    render(<Sidebar page="content" onNavigate={onNavigate} status={makeStatus()} />);

    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('button', { name: /总览 今日与最近收录/ })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /内容 剪贴板记录与文件传输/ })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /文件夹同步 增量同步、版本与回收站/ })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /设备与连接 配对与远程接入/ })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /设置 监听、启动与保存偏好/ })).toBeInTheDocument();
    expect(within(nav).getAllByRole('button')).toHaveLength(5);
    expect(within(nav).queryByRole('button', { name: /主动发送/ })).not.toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /内容 剪贴板记录/ })).toHaveAttribute('aria-current', 'page');

    await user.click(within(nav).getByRole('button', { name: /文件夹同步/ }));
    expect(onNavigate).toHaveBeenCalledWith('folders');
    await user.click(within(nav).getByRole('button', { name: /设备与连接/ }));
    expect(onNavigate).toHaveBeenCalledWith('devices');
    await user.click(within(nav).getByRole('button', { name: /内容 剪贴板记录/ }));
    expect(onNavigate).toHaveBeenCalledWith('content');
  });

  it('keeps workspace navigation on top and anchors settings in its own bottom group', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();

    render(<Sidebar page="overview" onNavigate={onNavigate} status={makeStatus()} />);

    const nav = screen.getByRole('navigation', { name: '主导航' });
    const preferences = within(nav).getByRole('group', { name: '偏好设置' });
    const buttons = within(nav).getAllByRole('button');

    expect(buttons.at(-1)).toHaveTextContent('设置');
    expect(within(preferences).getByRole('button', { name: /设置/ })).toBe(buttons.at(-1));
    expect(within(preferences).queryByRole('button', { name: /设备/ })).not.toBeInTheDocument();
    expect(nav.lastElementChild).toBe(preferences);

    await user.click(within(preferences).getByRole('button', { name: /设置/ }));
    expect(onNavigate).toHaveBeenCalledWith('settings');
  });

  it('marks settings as the current page when the bottom group is active', () => {
    render(<Sidebar page="settings" onNavigate={() => undefined} status={makeStatus()} />);

    const preferences = screen.getByRole('group', { name: '偏好设置' });
    const settings = within(preferences).getByRole('button', { name: /设置/ });

    expect(settings).toHaveAttribute('aria-current', 'page');
    expect(
      within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: /总览/ }),
    ).not.toHaveAttribute('aria-current');
  });

  it('collapses to an icon rail, keeps navigation usable, and remembers the state', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    const { unmount } = render(<Sidebar page="content" onNavigate={onNavigate} status={makeStatus()} />);

    const rail = screen.getByTestId('sidebar');
    expect(rail).toHaveAttribute('data-collapsed', 'false');
    await user.click(screen.getByRole('button', { name: '收起侧边栏' }));
    expect(rail).toHaveAttribute('data-collapsed', 'true');
    expect(rail).toHaveClass('w-[72px]');
    expect(screen.getByRole('button', { name: '展开侧边栏' })).toHaveAttribute('aria-expanded', 'false');

    const nav = screen.getByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('button', { name: /内容 剪贴板记录/ }));
    expect(onNavigate).toHaveBeenCalledWith('content');

    unmount();
    render(<Sidebar page="content" onNavigate={onNavigate} status={makeStatus()} />);
    expect(screen.getByTestId('sidebar')).toHaveAttribute('data-collapsed', 'true');
    await user.click(screen.getByRole('button', { name: '展开侧边栏' }));
    expect(screen.getByTestId('sidebar')).toHaveAttribute('data-collapsed', 'false');
  });
});
