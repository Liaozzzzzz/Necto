import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SettingsPage } from '@/pages/settings';
import { makeSettings, makeStatus } from '@/test/fixtures';
import type { SettingsUpdate } from '@/lib/types';

describe('SettingsPage', () => {
  it('splits settings into six vertical tabs with storage and permissions kept separate', async () => {
    const user = userEvent.setup();
    render(
      <SettingsPage
        settings={makeSettings()}
        status={makeStatus()}
        onRefreshStatus={vi.fn(async () => undefined)}
        onSave={vi.fn(async (input: SettingsUpdate) => makeSettings(input))}
      />,
    );

    const tablist = screen.getByRole('tablist', { name: '设置分类' });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      '关于本机',
      '外观与语言',
      '文件与剪贴板',
      '存储管理',
      '权限',
      '网络与重连',
    ]);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { name: '关于本机' })).toBeInTheDocument();
    expect(screen.getByText('ABOUT · 关于本机')).toBeInTheDocument();
    expect(screen.getByText('系统')).toBeInTheDocument();
    expect(screen.getByText('Windows')).toBeInTheDocument();
    expect(screen.getByText('0123456789abcdef0123456789abcdef')).toBeInTheDocument();
    expect(screen.getByText('v0.1.0-dev')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '登录后自动启动' })).toBeInTheDocument();
    // 其他页签的内容不会同时堆在首屏
    expect(screen.queryByRole('switch', { name: '自动监听系统剪贴板' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '文件与剪贴板' }));
    expect(screen.getByRole('switch', { name: '自动监听系统剪贴板' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: '同时接收的文件数量' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: '未置顶内容最多保留' })).toBeInTheDocument();
    expect(screen.queryByText('服务器地址')).not.toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { name: '剪贴板监听' })).toBeInTheDocument();
    expect(screen.getByText('LISTEN · 监听')).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByText('文件接收与保存位置')).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByText('本机数据位置')).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByText('保留策略')).toBeInTheDocument();
    expect(screen.getByTestId('settings-save-bar')).toHaveClass(
      'rounded-[20px]',
      'border-line-strong/70',
      'bg-paper-raised',
    );
    expect(screen.getByTestId('settings-save-bar')).not.toHaveClass('sticky', 'fixed', 'shadow-float');
    await user.click(screen.getByRole('tab', { name: '外观与语言' }));
    expect(screen.getByText('选择界面的底色、卡片和强调色，切换后立即生效。')).toBeInTheDocument();
    expect(screen.getByText('仅保存在这台设备，切换后立即生效。')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '存储管理' }));
    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { name: '存储管理' })).toBeInTheDocument();
    expect(screen.getByText('STORAGE · 存储管理')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Spool 存储上限（MiB）' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Spool 保留时间（小时）' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '权限' }));
    expect(within(screen.getByRole('tabpanel')).getByText('当前设备同步权限')).toBeInTheDocument();
    expect(screen.getByText('CONTENT PERMISSIONS · 内容权限')).toBeInTheDocument();
    expect(screen.queryByText(/默认应用于所有设备/)).not.toBeInTheDocument();
    expect(screen.queryByText('每台设备的发送/接收总开关不受影响。')).not.toBeInTheDocument();
    expect(screen.queryByText('连接偏好')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '网络与重连' }));
    expect(await screen.findByText('局域网直连')).toBeInTheDocument();
    expect(screen.getByText('LAN · 局域网直连')).toBeInTheDocument();
  });

  it('saves changed settings and reports validation errors from the backend', async () => {
    const user = userEvent.setup();
    const settings = makeSettings();
    let resolveSave: (() => void) | undefined;
    const onSave = vi.fn(async (input: SettingsUpdate) => {
      await new Promise<void>((resolve) => {
        resolveSave = resolve;
      });
      return makeSettings({ ...settings, ...input });
    });
    render(<SettingsPage settings={settings} onSave={onSave} />);

    const name = screen.getByLabelText('设备名称');
    await user.clear(name);
    await user.type(name, '新名字');
    await user.click(screen.getByRole('switch', { name: '登录后自动启动' }));
    expect(screen.getByRole('switch', { name: '登录后自动启动' })).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getAllByRole('button', { name: '保存更改' })[0]);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      device_name: '新名字',
      clipboard_enabled: true,
      poll_interval_ms: 750,
      autostart_enabled: true,
      download_dir: 'C:/Users/test/Downloads',
      auto_apply_max_age_minutes: 10,
      max_concurrent_incoming: 3,
      catch_up_enabled: true,
    });
    expect(
      screen.getAllByRole('button', { name: '正在保存…' }).every((button) => button.hasAttribute('disabled')),
    ).toBe(true);
    resolveSave?.();
    await waitFor(() => expect(screen.queryByRole('button', { name: '正在保存…' })).not.toBeInTheDocument());
  });

  it('surfaces a save error and keeps the draft', async () => {
    const user = userEvent.setup();
    const settings = makeSettings();
    const onSave = vi.fn(async () => {
      throw new Error('配置文件不可写');
    });
    render(<SettingsPage settings={settings} onSave={onSave} />);
    const name = screen.getByLabelText('设备名称');
    await user.clear(name);
    await user.type(name, '另一个名字');
    await user.click(screen.getAllByRole('button', { name: '保存更改' })[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('配置文件不可写');
    expect(screen.getByLabelText('设备名称')).toHaveValue('另一个名字');
  });

  it('disables autostart on platforms without the integration', () => {
    render(
      <SettingsPage
        settings={makeSettings({ autostart_supported: false })}
        onSave={vi.fn(async (input: SettingsUpdate) => makeSettings(input))}
      />,
    );
    expect(screen.getByRole('switch', { name: '登录后自动启动' })).toBeDisabled();
    expect(screen.getByText('当前平台暂不支持在应用内设置登录后自动启动。')).toBeInTheDocument();
  });

  it('explains the close-to-tray fallback when the tray is unavailable', () => {
    render(
      <SettingsPage
        settings={makeSettings()}
        trayAvailable={false}
        onSave={vi.fn(async (input: SettingsUpdate) => makeSettings(input))}
      />,
    );
    expect(screen.getByText(/当前环境无法使用系统托盘/)).toBeInTheDocument();
  });

  it('lets the user pick a download directory and resets to the system default', async () => {
    const user = userEvent.setup();
    const settings = makeSettings({ download_dir: 'D:/Incoming' });
    const onChooseDirectory = vi.fn(async () => 'D:/Downloads');
    const onSave = vi.fn(async (input: SettingsUpdate) => makeSettings({ ...settings, ...input }));
    render(<SettingsPage settings={settings} onSave={onSave} onChooseDirectory={onChooseDirectory} />);
    await user.click(screen.getByRole('tab', { name: '文件与剪贴板' }));
    const input = screen.getByLabelText('接收文件保存位置');
    expect(input).toHaveValue('D:/Incoming');

    await user.click(screen.getByRole('button', { name: '选择文件夹' }));
    await waitFor(() => expect(input).toHaveValue('D:/Downloads'));
    expect(onChooseDirectory).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '恢复默认位置' }));
    expect(input).toHaveValue('C:/Users/test/Downloads');
    await user.click(screen.getAllByRole('button', { name: '保存更改' })[0]);
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          download_dir: 'C:/Users/test/Downloads',
        }),
      ),
    );
  });

  it('edits the numeric limits with the shared InputNumber', async () => {
    const user = userEvent.setup();
    const settings = makeSettings();
    const onSave = vi.fn(async (input: SettingsUpdate) => makeSettings({ ...settings, ...input }));
    render(<SettingsPage settings={settings} onSave={onSave} />);

    await user.click(screen.getByRole('tab', { name: '文件与剪贴板' }));
    const clipAge = screen.getByRole('spinbutton', { name: '剪贴板自动应用最近分钟数' });
    await user.clear(clipAge);
    await user.type(clipAge, '120');
    expect(clipAge).toHaveValue(120);

    await user.click(screen.getByRole('tab', { name: '文件与剪贴板' }));
    const fileLimit = screen.getByRole('spinbutton', { name: '同时接收的文件数量' });
    await user.click(screen.getByRole('button', { name: '增加同时接收的文件数量' }));
    expect(fileLimit).toHaveValue(4);

    await user.click(screen.getAllByRole('button', { name: '保存更改' })[0]);
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          auto_apply_max_age_minutes: 120,
          max_concurrent_incoming: 4,
        }),
      ),
    );
  });

  it('edits the retention policy through the saved settings draft', async () => {
    const user = userEvent.setup();
    const settings = makeSettings();
    const onSave = vi.fn(async (input: SettingsUpdate) => makeSettings({ ...settings, ...input }));
    render(<SettingsPage settings={settings} onSave={onSave} />);

    await user.click(screen.getByRole('tab', { name: '文件与剪贴板' }));
    const days = screen.getByRole('spinbutton', { name: '未置顶内容最多保留' });
    const items = screen.getByRole('spinbutton', { name: '未置顶内容数量上限' });
    expect(days).toHaveValue(30);
    expect(items).toHaveValue(5000);

    await user.clear(days);
    await user.type(days, '14');
    await user.clear(items);
    await user.type(items, '2000');
    await user.click(screen.getAllByRole('button', { name: '保存更改' })[0]);

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          retain_days: 14,
          retain_items: 2000,
        }),
      ),
    );
  });

  it('keeps the save state and moves row hints into title info tooltips', async () => {
    const user = userEvent.setup();
    render(
      <SettingsPage settings={makeSettings()} onSave={vi.fn(async (input: SettingsUpdate) => makeSettings(input))} />,
    );

    expect(screen.queryByText('仅作为显示名称，不参与身份或安全判定。')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('所有设置已保存');
    expect(screen.queryByText('登录后 Necto 会自动启动并留在系统托盘，不打开主窗口。')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '文件与剪贴板' }));
    expect(
      screen.queryByText('开启后，新复制的文本会自动进入本机历史。系统标记为敏感的内容仍会被跳过。'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('暂停监听后不会读取新内容；已有历史和置顶条目不受影响。')).not.toBeInTheDocument();
    expect(screen.queryByText('0 表示不限制')).not.toBeInTheDocument();
    const fileLimitHint = screen.getByRole('button', { name: '同时接收的文件数量 · 更多说明' });
    await user.hover(fileLimitHint);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('0 表示不限制');
    expect(screen.queryByText('0 表示不重试')).not.toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: '自动监听系统剪贴板' }));
    expect(screen.getByRole('status')).toHaveTextContent('有未保存的更改');
    expect(
      screen.queryByText('有尚未保存的更改。保存后立即生效；设备名称更新会同时出现在总览与托盘中。'),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText('有未保存的更改')).toHaveLength(1);

    await user.click(screen.getByRole('tab', { name: '外观与语言' }));
    expect(screen.getByTestId('settings-save-bar')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '保存更改' })).toHaveLength(1);

    await user.click(screen.getByRole('tab', { name: '文件与剪贴板' }));
    expect(screen.queryByText('0 表示不限制')).not.toBeInTheDocument();
    expect(screen.queryByText('0 表示不重试')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '文件发送重试次数 · 更多说明' })).toBeInTheDocument();
    expect(screen.queryByText(/单个文件超过此大小时会拒绝接收/)).not.toBeInTheDocument();
  });
});
