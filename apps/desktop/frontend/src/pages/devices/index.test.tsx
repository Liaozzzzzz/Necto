import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DevicesPage as DevicesPageBase } from '@/pages/devices';
import { PairingPromptsProvider } from '@/pairing-context';
import type { ComponentProps } from 'react';
import { makeStatus } from '@/test/fixtures';
import type { DesktopDevice } from '@/lib/types';
import { CONTENT_MASK_ALL } from '@/lib/content';

function installBindings(overrides: Record<string, unknown> = {}) {
  const devices: DesktopDevice[] = [
    {
      device_id: 'local-id',
      name: '书房电脑',
      platform: 1,
      online: true,
      local: true,
      joined_at_ms: 1,
      last_seen_ms: 0,
    },
    {
      device_id: 'remote-id',
      name: '客厅电脑',
      platform: 0,
      online: true,
      local: false,
      joined_at_ms: 2,
      last_seen_ms: Date.now(),
      lan_address: '192.0.2.44:4433',
      server_online: true,
      via_server: true,
      accesses: [{ group_id: 'server-group', kind: 'server', state: 'active' }],
      routes: [{ group_id: 'server-group', transport: 'server', state: 'connected', source: 'server' }],
    },
  ];
  const GetDevices = vi.fn(async () => devices);
  const JoinHub = vi.fn(async () => ({
    device_id: 'local-id',
    hub_url: 'ws://nas:8080/ws/v1',
    sas: '123456',
    epoch: 1,
  }));
  const CreatePairingInvitation = vi.fn(async () => ({
    uri: 'necto://pair?v=1&group=test',
    qr_data_url: 'data:image/png;base64,AA==',
    expires_at_ms: Date.now() + 300_000,
  }));
  const CreateLocalPairingInvitation = vi.fn(async () => ({
    uri: 'necto://pair?v=1&group=local',
    qr_data_url: 'data:image/png;base64,BB==',
    expires_at_ms: Date.now() + 300_000,
  }));
  const PendingPairings = vi.fn(async () => []);
  const SendFiles = vi.fn(async (paths: string[]) =>
    paths.map((path, i) => ({ path, name: path.split('/').pop() ?? path, transfer_id: `t${i}` })),
  );
  const ChooseFilesToSend = vi.fn(async () => [{ path: '/tmp/a.txt', name: 'a.txt', transfer_id: 't0' }]);
  const RotateKey = vi.fn(async () => 2);
  const RevokeDevice = vi.fn(async (_deviceID: string) => 3);
  const RemoveServerAccess = vi.fn(async (_deviceID: string) => 3);
  const UnpairLocalDevice = vi.fn(async (_deviceID: string) => undefined);
  const ProbeLanPeer = vi.fn(async (_deviceID: string) => true);
  const ScanLanDevices = vi.fn(async () => undefined);
  const SetPeerPermissions = vi.fn(async () => ({}));
  const bindings = {
    GetDevices,
    JoinHub,
    CreatePairingInvitation,
    CreateLocalPairingInvitation,
    PendingPairings,
    SendFiles,
    ChooseFilesToSend,
    RotateKey,
    RevokeDevice,
    RemoveServerAccess,
    UnpairLocalDevice,
    ProbeLanPeer,
    ScanLanDevices,
    SetPeerPermissions,
    ...overrides,
  };
  const EventsOn = vi.fn(() => vi.fn());
  Object.defineProperty(window, 'go', {
    configurable: true,
    value: { main: { DesktopApp: { ...bindings, ...overrides } } },
  });
  Object.defineProperty(window, 'runtime', { configurable: true, value: { EventsOn } });
  return {
    GetDevices,
    JoinHub,
    CreatePairingInvitation,
    CreateLocalPairingInvitation,
    PendingPairings,
    SendFiles,
    ChooseFilesToSend,
    RotateKey,
    RevokeDevice,
    RemoveServerAccess,
    UnpairLocalDevice,
    ProbeLanPeer,
    ScanLanDevices,
    SetPeerPermissions,
    EventsOn,
  };
}

/** Pairing prompts are global now: the page test mounts their provider alongside it. */
function DevicesPage(props: ComponentProps<typeof DevicesPageBase>) {
  return (
    <PairingPromptsProvider showToast={props.onToast}>
      <DevicesPageBase {...props} />
    </PairingPromptsProvider>
  );
}

afterEach(() => {
  Reflect.deleteProperty(window, 'go');
  Reflect.deleteProperty(window, 'runtime');
});

async function openNetworkTab() {
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: '服务器接入' }));
  });
}

function openServerJoinDialog() {
  fireEvent.click(screen.getByRole('button', { name: '加入服务器设备网络' }));
}

function openDeviceMenu(name: string) {
  const row = screen.getByText(name).closest('li');
  expect(row).not.toBeNull();
  fireEvent.click(within(row!).getByRole('button', { name: `${name} · 设备操作` }));
}

describe('DevicesPage', () => {
  it('joins a hub from a pasted pairing URI without restarting', async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    const refresh = vi.fn(async () => undefined);
    const onToast = vi.fn();
    render(
      <DevicesPage status={makeStatus({ paired: false, online: false })} onRefreshStatus={refresh} onToast={onToast} />,
    );

    await openNetworkTab();
    openServerJoinDialog();

    const input = await screen.findByLabelText('服务器配对码');
    await user.type(input, 'necto://pair?v=1&group=abc');
    await user.click(screen.getByRole('button', { name: '接入服务器设备网络' }));
    await waitFor(() => expect(bindings.JoinHub).toHaveBeenCalledWith('necto://pair?v=1&group=abc'));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/已接入服务器设备网络/), 'success'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it('marks shared-group and local-group memberships on device rows', async () => {
    const GetDevices = vi.fn(async () => [
      { device_id: 'local-id', name: '本机', platform: 1, online: true, local: true, joined_at_ms: 1, last_seen_ms: 0 },
      {
        device_id: 'shared-id',
        name: '共享设备',
        platform: 0,
        online: true,
        local: false,
        joined_at_ms: 2,
        last_seen_ms: Date.now(),
        via_server: true,
      },
      {
        device_id: 'local-peer-id',
        name: '本地设备',
        platform: 3,
        online: true,
        local: false,
        joined_at_ms: 3,
        last_seen_ms: Date.now(),
        via_lan: true,
      },
    ]);
    installBindings({ GetDevices });
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    expect(await screen.findByText('共享设备')).toBeInTheDocument();
    expect(screen.getByText('共享设备')).toBeInTheDocument();
    expect(screen.getByText('本地设备')).toBeInTheDocument();
    expect(screen.getByTitle('通过服务器设备网络接入；同局域网时仍优先直连')).toBeInTheDocument();
    expect(screen.getByTitle('已与这台设备完成局域网配对')).toBeInTheDocument();
  });

  it('shows the connect-server entry only when no server group exists', async () => {
    installBindings();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: false, local_only: true })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    await openNetworkTab();

    expect(screen.getByTestId('server-empty')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '加入服务器设备网络' })).toBeInTheDocument();
    expect(screen.queryByLabelText('服务器配对码')).not.toBeInTheDocument();
    openServerJoinDialog();
    expect(await screen.findByRole('dialog', { name: '加入服务器设备网络' })).toBeInTheDocument();
    expect(screen.getByLabelText('服务器配对码')).toBeInTheDocument();
    expect(screen.queryByText('服务器设备管理')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /生成.*配对码/ })).not.toBeInTheDocument();
  });

  it('keeps the PC direction switch linked to the category masks', async () => {
    const bindings = installBindings();
    const devices = (await bindings.GetDevices()).map((device) =>
      device.local ? device : { ...device, send_mask: 0, receive_mask: 0 },
    );
    bindings.GetDevices.mockResolvedValue(devices);
    installBindings({ GetDevices: bindings.GetDevices, SetPeerPermissions: bindings.SetPeerPermissions });
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    await screen.findByText('客厅电脑');
    openDeviceMenu('客厅电脑');
    await userEvent.click(screen.getByRole('menuitem', { name: '管理内容权限 客厅电脑' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('switch', { name: '允许向该设备发送（总开关）' })).not.toBeChecked();

    await userEvent.click(within(dialog).getByRole('switch', { name: '允许向该设备发送文本' }));
    await waitFor(() => expect(bindings.SetPeerPermissions).toHaveBeenCalledWith('remote-id', 1, 0));
    bindings.SetPeerPermissions.mockClear();

    await userEvent.click(within(dialog).getByRole('switch', { name: '允许向该设备发送（总开关）' }));
    await waitFor(() => expect(bindings.SetPeerPermissions).toHaveBeenCalledWith('remote-id', CONTENT_MASK_ALL, 0));
  });

  it('opens per-device content permissions in a modal dialog', async () => {
    installBindings();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    await screen.findByText('客厅电脑');
    openDeviceMenu('客厅电脑');
    await userEvent.click(screen.getByRole('menuitem', { name: '管理内容权限 客厅电脑' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '客厅电脑' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '关闭' })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('requires an online server connection to generate an invitation', async () => {
    const bindings = installBindings();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: false, hub_url: 'ws://nas:8080/ws/v1' })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    await openNetworkTab();

    await screen.findByText('客厅电脑');
    expect(screen.getByText('服务器设备管理')).toBeInTheDocument();
    expect(screen.getByText('需要连接服务器才能生成服务器邀请。本机使用不受影响。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /生成.*配对码/ })).toBeDisabled();
    expect(bindings.CreatePairingInvitation).not.toHaveBeenCalled();
  });

  it('pins the current device above tabs and keeps the two sections in order', async () => {
    installBindings();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, hub_url: 'ws://nas:8080/ws/v1' })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    await screen.findByText('客厅电脑');
    const tabs = screen.getByRole('tablist', { name: '切换设备页分区' });
    const tabButtons = within(tabs).getAllByRole('tab');
    expect(tabButtons.map((tab) => tab.textContent)).toEqual([
      // The badge counts the remote peers listed in the panel — the local
      // device is pinned above the tabs and must not inflate it.
      '设备列表' + '1',
      '服务器接入' + '已连接',
    ]);
    expect(tabButtons[0]).toHaveAttribute('aria-selected', 'true');
    const localHeading = screen.getByRole('heading', { name: '书房电脑' });
    expect(localHeading.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 设备列表区：已配对设备在左，附近设备在右。
    await screen.findByText('客厅电脑');
    const deviceText = document.body.textContent ?? '';
    expect(deviceText.indexOf('已配对设备')).toBeGreaterThanOrEqual(0);
    expect(deviceText.indexOf('已配对设备')).toBeLessThan(deviceText.indexOf('附近设备'));
    // 服务器接入分区只保留服务器远程接入；连接偏好已经移到设置。
    await openNetworkTab();
    const networkText = document.body.textContent ?? '';
    const server = networkText.indexOf('REMOTE · 服务器远程接入');
    expect(server).toBeGreaterThanOrEqual(0);
    expect(networkText.indexOf('服务器设备管理')).toBeGreaterThan(server);
    expect(networkText).not.toContain('CONNECTION · 连接偏好');
    expect(screen.queryByText('自动重连')).not.toBeInTheDocument();
  });

  it('generates a local QR from the page header without touching server access', async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, hub_url: 'ws://nas:8080/ws/v1' })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    await screen.findByText('客厅电脑');
    await user.click(screen.getByRole('button', { name: '本机二维码' }));

    expect(bindings.CreateLocalPairingInvitation).toHaveBeenCalledTimes(1);
    expect(bindings.CreatePairingInvitation).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: '本机二维码' });
    expect(await within(dialog).findByAltText('本机配对二维码')).toBeInTheDocument();
    expect(within(dialog).getByText('等待另一台设备扫码…')).toBeInTheDocument();
    // The QR area is a fixed-height stage so generating/expired never collapse the dialog.
    expect(within(dialog).getByTestId('local-qr-stage')).toHaveClass('h-[300px]');
  });

  it('asks for the pairing SAS in a custom in-app modal', async () => {
    const user = userEvent.setup();
    let finish: ((value: Record<string, unknown>) => void) | undefined;
    const JoinHub = vi.fn(
      (_uri: string) =>
        new Promise<Record<string, unknown>>((resolve) => {
          finish = resolve;
        }),
    );
    const AnswerPairingConfirmation = vi.fn(async (_accept: boolean) => {
      finish?.({ device_id: 'local-id', hub_url: 'ws://nas:8080/ws/v1', sas: '654321', epoch: 1 });
    });
    const bindings = installBindings({ JoinHub, AnswerPairingConfirmation });
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: false, online: false })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={onToast}
      />,
    );

    await openNetworkTab();
    openServerJoinDialog();

    await user.type(await screen.findByLabelText('服务器配对码'), 'necto://pair?v=1&group=abc');
    await user.click(screen.getByRole('button', { name: '接入服务器设备网络' }));
    await waitFor(() => expect(JoinHub).toHaveBeenCalled());
    const subscription = (
      bindings.EventsOn.mock.calls as unknown as [string, (payload: { sas: string }) => void][]
    ).find((call) => call[0] === 'pairing:join-sas');
    expect(subscription).toBeDefined();
    act(() => {
      subscription![1]({ sas: '654321' });
    });

    const dialog = await screen.findByRole('dialog', { name: '核对另一台设备上的验证码' });
    expect(within(dialog).getByText('654321')).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['不一致，取消', '确认一致']);
    await user.click(within(dialog).getByRole('button', { name: '确认一致' }));
    await waitFor(() => expect(AnswerPairingConfirmation).toHaveBeenCalledWith(true));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/已接入服务器设备网络/), 'success'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows real devices and creates an invitation', async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, hub_url: 'ws://nas:8080/ws/v1' })}
        onRefreshStatus={vi.fn()}
        onToast={onToast}
      />,
    );

    expect(await screen.findByText('客厅电脑')).toBeInTheDocument();
    expect(screen.getByText('客厅电脑')).toBeInTheDocument();
    expect(screen.queryByText('192.0.2.44:4433')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /测试局域网直连 客厅电脑/ }));
    await waitFor(() => expect(bindings.ProbeLanPeer).toHaveBeenCalledWith('remote-id'));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/局域网直连成功/), 'success'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getAllByText('经服务器可达').length).toBeGreaterThanOrEqual(1);
    await openNetworkTab();
    await user.click(screen.getByRole('button', { name: /生成.*配对码/ }));
    await waitFor(() => expect(bindings.CreatePairingInvitation).toHaveBeenCalledTimes(1));
    expect(await screen.findByAltText('配对二维码')).toBeInTheDocument();
    // The pairing URI is deliberately absent from the rendered document; the
    // copy button can still place it on the clipboard.
    expect(document.body.textContent).not.toContain('necto://pair');
    expect(screen.getByText(/等待新设备使用配对码连接/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /选择文件/ })).not.toBeInTheDocument();
    expect(screen.queryByText('DROP · 文件投递')).not.toBeInTheDocument();
  });

  it('lists every nearby LAN device without exposing its IP address', async () => {
    installBindings();
    const unpairedId = 'f'.repeat(32);
    const unnamedId = 'e'.repeat(32);
    render(
      <DevicesPage
        status={makeStatus({
          paired: true,
          online: true,
          lan_devices: [
            { device_id: 'remote-id', address: '192.0.2.44:4433' },
            { device_id: unpairedId, address: '192.0.2.55:51000', name: 'Pixel 9' },
            { device_id: unnamedId, address: '192.0.2.56:51000' },
          ],
        })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    const heading = await screen.findByRole('heading', { name: /附近设备/ });
    const section = heading.closest('section');
    expect(section).not.toBeNull();
    const lanList = within(section!);
    expect(lanList.getByText('3')).toBeInTheDocument();
    expect(lanList.queryByText('192.0.2.44:4433')).not.toBeInTheDocument();
    expect(lanList.queryByText('192.0.2.55:51000')).not.toBeInTheDocument();
    expect(lanList.getByText('Pixel 9')).toBeInTheDocument();
    expect(lanList.getByText('附近设备')).toBeInTheDocument();
    expect(await lanList.findByText('客厅电脑')).toBeInTheDocument();
  });

  it('rescans nearby LAN devices on demand', async () => {
    const user = userEvent.setup();
    let finishScan!: () => void;
    const ScanLanDevices = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishScan = resolve;
        }),
    );
    installBindings({ ScanLanDevices });
    const refresh = vi.fn(async () => undefined);
    render(
      <DevicesPage status={makeStatus({ paired: true, online: true })} onRefreshStatus={refresh} onToast={vi.fn()} />,
    );

    const scan = await screen.findByRole('button', { name: '重新扫描' });
    await user.click(scan);
    expect(ScanLanDevices).toHaveBeenCalledTimes(1);
    const scanning = await screen.findByRole('button', { name: '扫描中…' });
    expect(scanning).toBeDisabled();

    await act(async () => {
      finishScan();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '重新扫描' })).not.toBeDisabled());
    expect(refresh).toHaveBeenCalled();
  });

  it('clears and explains an invitation after the phone loses or cancels the pairing', async () => {
    const user = userEvent.setup();
    let waiting = false;
    const PendingPairings = vi.fn(async () => (waiting ? [{ device_id: 'candidate-id', sas: '123456' }] : []));
    installBindings({ PendingPairings });
    const onToast = vi.fn();
    render(
      <DevicesPage status={makeStatus({ paired: true, online: true })} onRefreshStatus={vi.fn()} onToast={onToast} />,
    );

    await screen.findByText('客厅电脑');
    await openNetworkTab();
    waiting = true;
    await user.click(screen.getByRole('button', { name: /生成.*配对码/ }));
    await waitFor(() => expect(screen.getByText('123456')).toBeInTheDocument(), { timeout: 3000 });
    const sasDialog = screen.getByRole('dialog', { name: '请核对新设备的验证码' });
    expect(
      within(sasDialog)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['确认']);
    await user.click(within(sasDialog).getByRole('button', { name: '确认' }));
    waiting = false;
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看验证码' })).toBeInTheDocument();

    await waitFor(
      () => expect(onToast).toHaveBeenCalledWith('新设备拒绝加入，这个配对码已失效。请重新生成配对码。', 'danger'),
      { timeout: 8000 },
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('necto://pair?v=1&group=test')).not.toBeInTheDocument();
  }, 10_000);

  it('shows the new SAS when the same candidate retries the pairing', async () => {
    const user = userEvent.setup();
    let sas = '123456';
    const PendingPairings = vi.fn(async () => [{ device_id: 'candidate-id', sas }]);
    installBindings({ PendingPairings });
    render(
      <DevicesPage status={makeStatus({ paired: true, online: true })} onRefreshStatus={vi.fn()} onToast={vi.fn()} />,
    );

    await screen.findByText('客厅电脑');
    await openNetworkTab();
    await user.click(screen.getByRole('button', { name: /生成.*配对码/ }));
    expect(await screen.findByText('123456', undefined, { timeout: 3000 })).toBeInTheDocument();
    await user.click(
      within(screen.getByRole('dialog', { name: '请核对新设备的验证码' })).getByRole('button', { name: '确认' }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // A retry creates a fresh transcript (and SAS) for the same candidate
    // instead of leaving the old acknowledgement suppressing the prompt.
    sas = '654321';
    expect(await screen.findByText('654321', undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '请核对新设备的验证码' })).toBeInTheDocument();
  });

  it('rotates the group key only after confirmation', async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    const refresh = vi.fn(async () => undefined);
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, epoch: 1 })}
        onRefreshStatus={refresh}
        onToast={onToast}
      />,
    );

    await screen.findByText('客厅电脑');
    await openNetworkTab();
    expect(screen.getByText('第 1 版')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '更新密钥' }));
    expect(bindings.RotateKey).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '立即更新安全密钥？' })).toHaveTextContent(/当前为第 1 版密钥/);

    await user.click(screen.getByRole('button', { name: '确认更新' }));
    await waitFor(() => expect(bindings.RotateKey).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/安全密钥已更新为第 2 版/), 'success'),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it('revokes a remote device after confirmation', async () => {
    const user = userEvent.setup();
    const bindings = installBindings();
    const onToast = vi.fn();
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, epoch: 2 })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={onToast}
      />,
    );

    await screen.findByText('客厅电脑');
    openDeviceMenu('客厅电脑');
    await user.click(screen.getByRole('menuitem', { name: '移除 客厅电脑 的服务器访问' }));
    expect(screen.getByRole('dialog', { name: '移除 客厅电脑 的服务器访问？' })).toHaveTextContent(
      /局域网配对不受影响/,
    );

    await user.click(screen.getByRole('button', { name: '确认移除' }));
    await waitFor(() => expect(bindings.RemoveServerAccess).toHaveBeenCalledWith('remote-id'));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        expect.stringMatching(/已移除 客厅电脑 的服务器访问。安全密钥已更新为第 3 版/),
        'success',
      ),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('merges local and server access on one device row and keeps routes explicit', async () => {
    const user = userEvent.setup();
    const GetDevices = vi.fn(async () => [
      {
        device_id: 'local-id',
        name: '书房电脑',
        platform: 1,
        online: true,
        local: true,
        joined_at_ms: 1,
        last_seen_ms: 0,
      },
      {
        device_id: 'remote-id',
        name: '客厅电脑',
        platform: 0,
        online: true,
        local: false,
        joined_at_ms: 2,
        last_seen_ms: Date.now(),
        server_online: true,
        direct_online: true,
        via_server: true,
        via_lan: true,
        accesses: [
          { group_id: 'server-group', kind: 'server', state: 'active' },
          { group_id: 'local-group', kind: 'local', state: 'active' },
        ],
        routes: [
          { group_id: 'server-group', transport: 'server', state: 'connected', source: 'server' },
          { group_id: 'local-group', transport: 'lan', state: 'connected', source: 'lan_direct' },
        ],
      },
    ]);
    const bindings = installBindings({ GetDevices });
    render(
      <DevicesPage
        status={makeStatus({ paired: true, online: true, epoch: 2 })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    expect(await screen.findByText('客厅电脑')).toBeInTheDocument();
    const row = screen.getByText('客厅电脑').closest('li');
    expect(row).not.toBeNull();
    const deviceRow = within(row!);
    expect(deviceRow.getByText('服务器远程接入')).toBeInTheDocument();
    expect(deviceRow.getByText('局域网配对')).toBeInTheDocument();
    expect(deviceRow.getByText('局域网直连')).toBeInTheDocument();

    openDeviceMenu('客厅电脑');
    await user.click(deviceRow.getByRole('menuitem', { name: '解除与 客厅电脑 的局域网配对' }));
    const dialog = screen.getByRole('dialog', { name: '解除与 客厅电脑 的局域网配对？' });
    expect(dialog).toHaveTextContent('服务器远程接入不受影响');
    expect(bindings.UnpairLocalDevice).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: '确认解除' }));
    await waitFor(() => expect(bindings.UnpairLocalDevice).toHaveBeenCalledWith('remote-id'));
    expect(bindings.RemoveServerAccess).not.toHaveBeenCalled();
  });

  it('shows a normal empty state with both access actions', async () => {
    const GetDevices = vi.fn(async () => [
      {
        device_id: 'local-id',
        name: '书房电脑',
        platform: 1,
        online: true,
        local: true,
        joined_at_ms: 1,
        last_seen_ms: 0,
      },
    ]);
    installBindings({ GetDevices });
    render(
      <DevicesPage
        status={makeStatus({ paired: false, online: false, server_access_state: 'none' })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    expect(await screen.findByText('还没有其他设备')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /附近设备/ })).toBeInTheDocument();
    await openNetworkTab();
    expect(screen.getByRole('heading', { name: '服务器远程接入' })).toBeInTheDocument();
    openServerJoinDialog();
    expect(screen.getByLabelText('服务器配对码')).toBeInTheDocument();
  });
  it('does not show an info button beside the nearby rescan action', async () => {
    installBindings();
    render(
      <DevicesPage
        status={makeStatus({
          paired: true,
          online: true,
          lan_devices: [{ device_id: 'c'.repeat(32), address: '192.0.2.55:51000', name: 'Pixel 9' }],
        })}
        onRefreshStatus={vi.fn(async () => undefined)}
        onToast={vi.fn()}
      />,
    );

    const heading = await screen.findByRole('heading', { name: /附近设备/ });
    const section = heading.closest('section');
    expect(section).not.toBeNull();
    expect(within(section!).queryByRole('button', { name: '更多说明' })).not.toBeInTheDocument();
  });
});
