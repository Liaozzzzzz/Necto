import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ContentView as ContentPage } from '@/pages/content';
import type { HistoryPanelProps } from '@/lib/content';
import { makeEvent, makeFileHistoryResult, makeFileItem, makeStatus } from '@/test/fixtures';
import type { FileHistoryItem, FileHistoryQuery } from '@/lib/types';
import { formatDateTime } from '@/lib/format';

function installContentBridge(items: FileHistoryItem[] = [makeFileItem({ name: '季度报告.pdf' })]) {
  const SendText = vi.fn(async (text: string) => makeEvent({ preview: text }));
  const CaptureCurrentClipboard = vi.fn(async () => ({
    captured: true,
    reason: 'captured',
    event: makeEvent({ id: '019b3dc0-0000-7000-8000-000000000301' }),
  }));
  const ChooseFilesToSend = vi.fn(async () => [
    { path: '/tmp/季度报告.pdf', name: '季度报告.pdf', transfer_id: 'chosen-0' },
  ]);
  const SendFiles = vi.fn(async (paths: string[]) =>
    paths.map((path, index) => ({ path, name: path.split('/').pop() ?? path, transfer_id: `drop-${index}` })),
  );
  const GetFileHistory = vi.fn(async (query: FileHistoryQuery) => {
    let list = [...items];
    if (query.query.trim()) {
      const needle = query.query.toLowerCase();
      list = list.filter((item) => `${item.name} ${item.local_path} ${item.error}`.toLowerCase().includes(needle));
    }
    return makeFileHistoryResult({
      items: list,
      total: list.length,
      has_more: false,
      summary: { sent: 1, received: 0, active: 0, failed: 0 },
    });
  });
  const CancelTransfer = vi.fn(async () => true);
  const CancelFileTarget = vi.fn(async () => true);
  const RetryFileTarget = vi.fn(async () => 1);
  const OpenLocalFile = vi.fn(async () => undefined);
  const RevealLocalFile = vi.fn(async () => undefined);
  const GetLocalFilePreview = vi.fn(async () => '');
  const SetFilePinned = vi.fn(async () => undefined);
  const DeleteFileItem = vi.fn(async () => undefined);
  let drop: ((x: number, y: number, paths: string[]) => void) | undefined;
  const OnFileDrop = vi.fn((callback: (_x: number, _y: number, paths: string[]) => void) => {
    drop = callback;
  });
  Object.defineProperty(window, 'go', {
    configurable: true,
    value: {
      main: {
        DesktopApp: {
          SendText,
          CaptureCurrentClipboard,
          ChooseFilesToSend,
          SendFiles,
          GetFileHistory,
          CancelTransfer,
          CancelFileTarget,
          RetryFileTarget,
          OpenLocalFile,
          RevealLocalFile,
          GetLocalFilePreview,
          SetFilePinned,
          DeleteFileItem,
        },
      },
    },
  });
  Object.defineProperty(window, 'runtime', {
    configurable: true,
    value: { EventsOn: vi.fn(() => vi.fn()), OnFileDrop, OnFileDropOff: vi.fn() },
  });
  return {
    SendText,
    CaptureCurrentClipboard,
    ChooseFilesToSend,
    SendFiles,
    GetFileHistory,
    CancelTransfer,
    CancelFileTarget,
    RetryFileTarget,
    OpenLocalFile,
    RevealLocalFile,
    GetLocalFilePreview,
    SetFilePinned,
    DeleteFileItem,
    drop: () => drop,
  };
}

afterEach(() => {
  Reflect.deleteProperty(window, 'go');
  Reflect.deleteProperty(window, 'runtime');
});

function makeHistoryProps(overrides: Partial<HistoryPanelProps> = {}): HistoryPanelProps {
  const noop = () => undefined;
  return {
    history: [],
    selectedId: null,
    detail: null,
    deliveries: [],
    detailLoading: false,
    loading: false,
    query: '',
    pinnedOnly: false,
    recipientFilterName: null,
    onClearRecipientFilter: noop,
    onFilterRecipient: noop,
    busy: null,
    hasMore: false,
    loadingMore: false,
    onQueryChange: noop,
    onPinnedOnlyChange: noop,
    onSelect: noop,
    onApply: noop,
    onTogglePin: noop,
    onDelete: noop,
    onRetryDelivery: noop,
    onClear: async () => undefined,
    onLoadMore: noop,
    ...overrides,
  };
}

function renderPage(
  statusOverrides: Parameters<typeof makeStatus>[0] = {},
  events: ReturnType<typeof makeEvent>[] = [],
  opts: {
    draft?: string;
    history?: Partial<HistoryPanelProps>;
    /** Render inside the shell's page scroller so scrolling can be exercised. */
    scroller?: boolean;
  } = {},
) {
  const onToast = vi.fn();
  const onSelect = vi.fn();
  const onKindFilterChange = vi.fn();
  const onQueryChange = vi.fn();
  const onDraftChange = vi.fn();
  const status = makeStatus({ paired: true, online: true, sync_available: true, ...statusOverrides });
  const history = makeHistoryProps({
    history: events,
    onSelect,
    onKindFilterChange,
    onQueryChange,
    ...opts.history,
  });
  const page = (
    <ContentPage
      status={status}
      draft={opts.draft ?? ''}
      onDraftChange={onDraftChange}
      onToast={onToast}
      history={history}
      refreshToken={0}
    />
  );
  const view = render(opts.scroller ? <main data-scroll-root="">{page}</main> : page);
  return { ...view, onToast, onSelect, onKindFilterChange, onQueryChange, onDraftChange, history };
}

describe('ContentPage', () => {
  it('merges clipboard records and transfers into one time-ordered timeline', async () => {
    installContentBridge([
      makeFileItem({ transfer_id: 'file-new', name: '最新文件.bin', updated_at_ms: 1_766_000_003_000 }),
      makeFileItem({ transfer_id: 'file-old', name: '旧文件.bin', updated_at_ms: 1_766_000_000_500 }),
    ]);
    renderPage({}, [
      makeEvent({ id: 'clip-1', preview: '最旧文字', received_at_ms: 1_766_000_000_100 }),
      makeEvent({ id: 'clip-2', preview: '中间图片', kind: 3, received_at_ms: 1_766_000_002_000 }),
    ]);

    const timeline = await screen.findByRole('region', { name: '内容流' });
    await waitFor(() => expect(within(timeline).getByText('最新文件.bin')).toBeInTheDocument());

    const rows = within(timeline)
      .getAllByRole('listitem')
      .map((row) => row.textContent ?? '');
    expect(rows[0]).toContain('最新文件.bin');
    expect(rows[1]).toContain('中间图片');
    expect(rows[2]).toContain('旧文件.bin');
    expect(rows[3]).toContain('最旧文字');
  });

  it('only mounts the timeline window when the record list is very long', async () => {
    installContentBridge([]);
    const events = Array.from({ length: 1000 }, (_, index) =>
      makeEvent({
        id: `bulk-${index}`,
        preview: `批量记录 ${index}`,
        received_at_ms: 1_766_000_000_000 - index * 1000,
      }),
    );
    renderPage({}, events);

    const timeline = await screen.findByRole('region', { name: '内容流' });
    await waitFor(() => expect(within(timeline).getAllByRole('listitem').length).toBeGreaterThan(0));

    const rows = within(timeline).getAllByRole('listitem');
    expect(rows.length).toBeLessThan(60);
    expect(within(timeline).getByText('批量记录 0')).toBeInTheDocument();
  });

  it('advances the timeline window when the page scroller moves', async () => {
    installContentBridge([]);
    const events = Array.from({ length: 500 }, (_, index) =>
      makeEvent({
        id: `scroll-${index}`,
        preview: `滚动记录 ${index}`,
        received_at_ms: 1_766_000_000_000 - index * 1000,
      }),
    );
    const { container } = renderPage({}, events, { scroller: true });

    const timeline = await screen.findByRole('region', { name: '内容流' });
    await waitFor(() => expect(within(timeline).getByText('滚动记录 0')).toBeInTheDocument());
    const scroller = container.querySelector('main');
    expect(scroller).not.toBeNull();

    await act(async () => {
      if (scroller) {
        scroller.scrollTop = 3000;
        scroller.dispatchEvent(new Event('scroll'));
      }
    });

    await waitFor(() => expect(within(timeline).getByText('滚动记录 40')).toBeInTheDocument());
    expect(within(timeline).queryByText('滚动记录 0')).not.toBeInTheDocument();
  });

  it('puts the file status in a right-side summary column and keeps quick actions out of the title', async () => {
    installContentBridge([
      makeFileItem({
        transfer_id: 'layout-file',
        name: '布局测试.bin',
        size_bytes: 2048,
        bytes_done: 1024,
        delivery_state: 'sending',
      }),
    ]);
    renderPage();

    const titleLine = await screen.findByTestId('content-title-line-file:layout-file');
    const status = screen.getByTestId('content-row-status-file:layout-file');
    const metaLine = screen.getByTestId('content-meta-line-file:layout-file');
    const actions = screen.getByTestId('content-row-actions-file:layout-file');

    expect(metaLine).not.toContainElement(status);
    expect(titleLine).not.toContainElement(status);
    expect(metaLine.parentElement).toBe(titleLine.parentElement);
    expect(actions).not.toHaveClass('absolute');
    // A fixed-width action rail keeps the status pill at the same right edge.
    expect(actions).toHaveClass('w-[118px]', 'justify-end');
    expect(actions.parentElement).toBe(titleLine.closest('li'));
    expect(status).toHaveClass('text-gold');
    expect(status).toHaveClass('rounded-full');
    expect(status).toHaveClass('self-center');
    // Content previews can span two lines; long text no longer truncates to one.
    expect(titleLine.firstElementChild).toHaveClass('line-clamp-2');
  });

  it('shows compact recipient counts in the outgoing file status text', async () => {
    installContentBridge([
      makeFileItem({
        transfer_id: 'partial-file',
        name: '部分送达.bin',
        direction: 'out',
        delivery_state: 'partial_delivered',
        targets: [
          {
            peer_id: 'peer-a',
            peer_name: '手机',
            state: 'delivered',
            updated_at_ms: 1,
          },
          {
            peer_id: 'peer-b',
            peer_name: '电脑',
            state: 'failed',
            reason: 'retry_limit',
            updated_at_ms: 2,
          },
        ],
      }),
    ]);
    renderPage();

    const status = await screen.findByTestId('content-row-status-file:partial-file');
    expect(status).toHaveTextContent('部分送达');
    expect(status).toHaveTextContent('1/2');
    expect(status).toHaveAttribute('aria-label', '已送达 1/2');
  });

  it('emphasizes list status text by outcome', async () => {
    installContentBridge([
      makeFileItem({ transfer_id: 'status-delivered', name: '送达.bin', delivery_state: 'delivered' }),
      makeFileItem({ transfer_id: 'status-failed', name: '失败.bin', delivery_state: 'failed' }),
    ]);
    renderPage();

    const delivered = await screen.findByTestId('content-row-status-file:status-delivered');
    const failed = screen.getByTestId('content-row-status-file:status-failed');
    expect(delivered).toHaveClass('text-moss');
    expect(failed).toHaveClass('text-danger');
  });

  it('filters the merged timeline by the shared content categories', async () => {
    installContentBridge([makeFileItem({ name: '季度报告.pdf' })]);
    const user = userEvent.setup();
    const { onKindFilterChange } = renderPage({}, [
      makeEvent({ id: 'clip-text', preview: '一段文字' }),
      makeEvent({ id: 'clip-image', kind: 3, preview: '一张截图' }),
      makeEvent({ id: 'clip-link', preview: 'https://example.com' }),
      makeEvent({ id: 'clip-html', kind: 1, preview: '<b>网页内容</b>' }),
    ]);
    await screen.findByText('季度报告.pdf');
    const filters = screen.getByRole('region', { name: '筛选' });

    expect(within(filters).getByRole('button', { name: '全部 5' })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: '文件 1' })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: '图片 1' })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: '文本 1' })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: '链接 1' })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: 'HTML 1' })).toBeInTheDocument();
    expect(within(filters).queryByRole('button', { name: /颜色/ })).not.toBeInTheDocument();
    expect(within(filters).queryByRole('button', { name: /RTF|富文本/ })).not.toBeInTheDocument();

    await user.click(within(filters).getByRole('button', { name: '文件 1' }));
    expect(screen.getByText('季度报告.pdf')).toBeInTheDocument();
    expect(screen.queryByText('一段文字')).not.toBeInTheDocument();
    expect(onKindFilterChange).toHaveBeenLastCalledWith(null);

    await user.click(within(filters).getByRole('button', { name: '图片 1' }));
    expect(screen.getByText('一张截图')).toBeInTheDocument();
    expect(screen.queryByText('一段文字')).not.toBeInTheDocument();
    expect(screen.queryByText('季度报告.pdf')).not.toBeInTheDocument();

    await user.click(within(filters).getByRole('button', { name: '文本 1' }));
    expect(screen.getByText('一段文字')).toBeInTheDocument();
    expect(screen.queryByText('一张截图')).not.toBeInTheDocument();

    await user.click(within(filters).getByRole('button', { name: '链接 1' }));
    expect(screen.getByText('https://example.com')).toBeInTheDocument();
    expect(screen.queryByText('一段文字')).not.toBeInTheDocument();

    await user.click(within(filters).getByRole('button', { name: 'HTML 1' }));
    expect(screen.getByText('<b>网页内容</b>')).toBeInTheDocument();
    expect(screen.queryByText('https://example.com')).not.toBeInTheDocument();
  });

  it('debounces one search box into both the clipboard query and the file query', async () => {
    const bindings = installContentBridge([
      makeFileItem({ name: '季度报告.pdf' }),
      makeFileItem({ transfer_id: 'other', name: '设计稿.zip' }),
    ]);
    const user = userEvent.setup();
    const { onQueryChange } = renderPage({}, [makeEvent({ preview: 'hello world' })]);
    await screen.findByText('设计稿.zip');

    await user.type(screen.getByRole('searchbox', { name: '搜索内容' }), '季度');
    await waitFor(() => expect(onQueryChange).toHaveBeenLastCalledWith('季度'));
    await waitFor(() =>
      expect(bindings.GetFileHistory).toHaveBeenLastCalledWith(expect.objectContaining({ query: '季度' })),
    );
    await waitFor(() => expect(screen.queryByText('设计稿.zip')).not.toBeInTheDocument());
    expect(screen.getByText('季度报告.pdf')).toBeInTheDocument();
  });

  it('toggles the pinned-only filter for both sources', async () => {
    installContentBridge([
      makeFileItem({ transfer_id: 'pinned-file', name: '置顶文件.zip', pinned: true }),
      makeFileItem({ transfer_id: 'plain-file', name: '普通文件.zip' }),
    ]);
    const user = userEvent.setup();
    const onPinnedOnlyChange = vi.fn();
    renderPage(
      {},
      [
        makeEvent({ id: 'pinned-clip', preview: '置顶文字', pinned: true }),
        makeEvent({ id: 'plain-clip', preview: '普通文字' }),
      ],
      { history: { onPinnedOnlyChange } },
    );
    await screen.findByText('置顶文件.zip');

    await user.click(screen.getByRole('button', { name: '仅看置顶' }));
    expect(onPinnedOnlyChange).toHaveBeenCalledWith(true);
  });

  it('expands the send panel and sends composed text', async () => {
    const bindings = installContentBridge();
    const user = userEvent.setup();
    const { onToast } = renderPage({}, [], { draft: '从内容页发送' });

    expect(screen.queryByLabelText('要发送的文字')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '发送文字' }));
    expect(screen.getByLabelText('要发送的文字')).toHaveValue('从内容页发送');
    await user.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(bindings.SendText).toHaveBeenCalledWith('从内容页发送'));
    expect(onToast).toHaveBeenCalledWith('已保存到本机历史，并加入待发送队列。', 'success');
  });

  it('keeps composed sensitive text local and does not clear the draft', async () => {
    const bindings = installContentBridge();
    bindings.SendText.mockResolvedValueOnce(makeEvent({ preview: 'password: hunter2', sensitive: true }));
    const user = userEvent.setup();
    const { onToast, onDraftChange } = renderPage({}, [], { draft: 'password: hunter2' });

    await user.click(screen.getByRole('button', { name: '发送文字' }));
    await user.click(screen.getByRole('button', { name: '发送' }));

    const message = '这条内容被识别为敏感，只保存在本机历史，尚未发送。可在历史中确认发送。';
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(message, 'info'));
    expect(bindings.SendText).toHaveBeenCalledWith('password: hunter2');
    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it('sends the richest current clipboard representation through the explicit action', async () => {
    const bindings = installContentBridge();
    const user = userEvent.setup();
    const { onToast } = renderPage();

    await user.click(screen.getByRole('button', { name: '发送当前剪贴板' }));

    await waitFor(() => expect(bindings.CaptureCurrentClipboard).toHaveBeenCalledTimes(1));
    expect(onToast).toHaveBeenCalledWith('已保存当前剪贴板内容，并加入待发送队列。', 'success');
  });

  it('keeps a detected sensitive clipboard item local until confirmed in its detail', async () => {
    const bindings = installContentBridge();
    bindings.CaptureCurrentClipboard.mockResolvedValueOnce({
      captured: true,
      reason: 'captured',
      event: makeEvent({ sensitive: true }),
    });
    const user = userEvent.setup();
    const { onToast } = renderPage();

    await user.click(screen.getByRole('button', { name: '发送当前剪贴板' }));

    const message = '这条内容被识别为敏感，只保存在本机历史，尚未发送。可在历史中确认发送。';
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(message, 'info'));
  });

  it('keeps a drop target and the file chooser on the same page', async () => {
    const bindings = installContentBridge();
    const user = userEvent.setup();
    const { onToast } = renderPage();

    await user.click(screen.getByRole('button', { name: '选择文件' }));
    await waitFor(() => expect(bindings.ChooseFilesToSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('已开始发送 1 个文件，可在文件历史查看进度。', 'success'));

    await waitFor(() => expect(bindings.drop()).toBeDefined());
    act(() => bindings.drop()?.(10, 20, ['/tmp/设计稿.zip']));
    await waitFor(() => expect(bindings.SendFiles).toHaveBeenCalledWith(['/tmp/设计稿.zip']));
  });

  it('disables every send control when there is no target device', () => {
    installContentBridge();
    renderPage({ paired: false, online: false, sync_available: false });

    expect(screen.getByText('还没有可接收内容的设备，请先到“设备与连接”页接入设备。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '选择文件' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '发送当前剪贴板' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '发送文字' })).toBeDisabled();
  });

  it('selects a clipboard row for its detail panel in place', async () => {
    installContentBridge();
    const user = userEvent.setup();
    const { onSelect } = renderPage({}, [makeEvent({ id: 'clip-1', preview: '混排的文字记录' })]);
    await screen.findByText('混排的文字记录');

    await user.click(screen.getByRole('button', { name: /混排的文字记录/ }));
    expect(onSelect).toHaveBeenCalledWith('clip-1');
  });

  it('opens the inline file detail panel from a transfer row', async () => {
    installContentBridge([
      makeFileItem({
        transfer_id: 'file-1',
        direction: 'in',
        receive_state: 'received',
        name: '设计稿.zip',
        local_path: '/Users/me/Downloads/设计稿.zip',
      }),
    ]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /设计稿.zip/ }));

    const detail = await screen.findByTestId('file-detail');
    expect(within(detail).getByText('/Users/me/Downloads/设计稿.zip')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭详情' })).toBeInTheDocument();
  });

  it('shows the source device on incoming file rows, like clipboard rows', async () => {
    installContentBridge([
      makeFileItem({
        transfer_id: 'file-in-1',
        direction: 'in',
        receive_state: 'received',
        name: '收到的设计稿.zip',
        sender_name: '书房电脑',
      }),
      makeFileItem({
        transfer_id: 'file-out-1',
        direction: 'out',
        name: '发出的设计稿.zip',
        sender_name: '这台电脑',
      }),
    ]);
    renderPage();

    const incoming = await screen.findByRole('button', { name: /收到的设计稿.zip/ });
    expect(within(incoming).getByText('来自 书房电脑')).toBeInTheDocument();
    const outgoing = screen.getByRole('button', { name: /发出的设计稿.zip/ });
    expect(within(outgoing).queryByText(/来自/)).not.toBeInTheDocument();
  });

  it('shows direction and source in row metadata without title chips', async () => {
    installContentBridge([
      makeFileItem({
        transfer_id: 'file-in-1',
        direction: 'in',
        receive_state: 'received',
        name: '收到的文件.txt',
      }),
      makeFileItem({ transfer_id: 'file-out-1', direction: 'out', name: '发出的文件.txt' }),
    ]);
    renderPage(
      {},
      [
        makeEvent({
          id: 'clip-in',
          preview: '手机发来的文字',
          origin: 'phone-device',
          received_at_ms: 1_766_000_002_000,
        }),
        makeEvent({
          id: 'clip-local',
          preview: '本机复制的文字',
          origin: 'local-device',
          received_at_ms: 1_766_000_001_000,
        }),
        makeEvent({
          id: 'clip-sent',
          preview: '我发出的文字',
          origin: 'local-device',
          sent_to_device: true,
          received_at_ms: 1_766_000_003_000,
        }),
        makeEvent({
          id: 'clip-sent-local-only',
          preview: '没有发送给设备',
          origin: 'local-device',
          sent_by_user: true,
          received_at_ms: 1_766_000_004_000,
        }),
      ],
      {
        history: { localDeviceId: 'local-device', originLabels: { 'phone-device': 'Pixel 9' } },
      },
    );

    const incomingClip = await screen.findByRole('button', { name: /手机发来的文字/ });
    expect(within(incomingClip).queryByText('接收')).not.toBeInTheDocument();
    expect(within(incomingClip).getByText('来自 Pixel 9')).toBeInTheDocument();
    const localClip = screen.getByRole('button', { name: /本机复制的文字/ });
    expect(within(localClip).getByText('本机')).toBeInTheDocument();
    const sentClip = screen.getByRole('button', { name: /我发出的文字/ });
    expect(within(sentClip).getByText('发送')).toBeInTheDocument();
    const localOnlyClip = screen.getByRole('button', { name: /没有发送给设备/ });
    expect(within(localOnlyClip).getByText('本机')).toBeInTheDocument();

    const incomingFile = screen.getByRole('button', { name: /收到的文件\.txt/ });
    expect(within(incomingFile).queryByText('接收')).not.toBeInTheDocument();
    expect(within(incomingFile).getByText('来自 书房电脑')).toBeInTheDocument();
    const outgoingFile = screen.getByRole('button', { name: /发出的文件\.txt/ });
    expect(within(outgoingFile).getByText('发送')).toBeInTheDocument();
  });

  it('shows aggregate status on clipboard rows and a receive state on received content', async () => {
    installContentBridge();
    renderPage(
      {},
      [
        makeEvent({
          id: 'clip-partial',
          preview: '群发剪贴板内容',
          origin: 'local-device',
          sent_to_device: true,
          delivery_state: 'partial_delivered',
          delivery_total: 2,
          delivery_delivered: 1,
          received_at_ms: 1_766_000_002_000,
        }),
        makeEvent({
          id: 'clip-received',
          preview: '手机发来的文字',
          origin: 'phone-device',
          received_at_ms: 1_766_000_001_000,
        }),
      ],
      {
        history: { localDeviceId: 'local-device', originLabels: { 'phone-device': 'Pixel 9' } },
      },
    );

    const partial = await screen.findByTestId('content-row-status-clip:clip-partial');
    expect(partial).toHaveTextContent('部分送达');
    expect(partial).toHaveTextContent('1/2');
    expect(partial.closest('button')).toHaveTextContent('发送给 2 台设备');
    const received = screen.getByTestId('content-row-status-clip:clip-received');
    expect(received).toHaveTextContent('已接收');
  });

  it('opens the task manager with per-recipient tasks and status filters', async () => {
    installContentBridge([]);
    const app = (
      window as unknown as {
        go: { main: { DesktopApp: Record<string, unknown> } };
      }
    ).go.main.DesktopApp;
    const sentClip = makeEvent({
      id: 'clip-task-1',
      preview: '发出的文字',
      origin: 'local-device',
      sent_to_device: true,
    });
    const outFile = makeFileItem({
      transfer_id: 'file-task-1',
      direction: 'out',
      name: '上传.bin',
      size_bytes: 1024,
      bytes_done: 512,
      delivery_state: 'sending',
      targets: [
        {
          peer_id: 'peer-2',
          peer_name: '书房手机',
          state: 'sending',
          updated_at_ms: 1_766_000_000_000,
        },
      ],
    });
    app.GetHistory = vi.fn(async () => [sentClip]);
    app.GetEventDeliveries = vi.fn(async () => [
      {
        peer_id: 'peer-1',
        peer_name: '客厅电脑',
        state: 'pending',
        retry_count: 2,
        updated_at_ms: 1_766_000_000_000,
        next_try_ms: 1_766_000_060_000,
      },
    ]);
    app.GetFileHistory = vi.fn(async () =>
      makeFileHistoryResult({
        items: [outFile],
        total: 1,
        has_more: false,
        summary: { sent: 1, received: 0, active: 1, failed: 0 },
      }),
    );
    const user = userEvent.setup();
    renderPage({}, [], { history: { localDeviceId: 'local-device' } });

    await user.click(await screen.findByRole('button', { name: /任务管理/ }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText('上传.bin')).toBeInTheDocument());

    expect(within(dialog).getByText('显示 2 / 2 个任务')).toBeInTheDocument();
    expect(within(dialog).getByText('发送给 书房手机')).toBeInTheDocument();
    expect(within(dialog).getByText('发送给 客厅电脑')).toBeInTheDocument();
    expect(within(dialog).getByText('已重试 2/5 次')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '进行中 1' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '待重试 1' })).toBeInTheDocument();
    expect(within(dialog).getByText(`下次发送 ${formatDateTime(1_766_000_060_000)}`)).toBeInTheDocument();
    expect(within(dialog).getAllByText(/上次发送 /).length).toBeGreaterThanOrEqual(2);
    expect(app.GetEventDeliveries).toHaveBeenCalledWith('clip-task-1');

    await user.click(within(dialog).getByRole('button', { name: '进行中 1' }));
    expect(within(dialog).getByText('显示 1 / 2 个任务')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /任务管理/ }));
    const reopened = await screen.findByRole('dialog');
    await waitFor(() => expect(within(reopened).getByText('显示 2 / 2 个任务')).toBeInTheDocument());
    expect(within(reopened).getByRole('button', { name: '进行中 1' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('loads an image file preview and opens or reveals its saved file', async () => {
    const bindings = installContentBridge([
      makeFileItem({
        transfer_id: 'file-image-1',
        direction: 'in',
        receive_state: 'received',
        name: '截图.png',
        mime: 'image/png',
        local_path: '/Users/me/Downloads/截图.png',
      }),
    ]);
    bindings.GetLocalFilePreview.mockResolvedValue('data:image/png;base64,AAAA');
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /截图.png/ }));
    const detail = await screen.findByTestId('file-detail');
    expect(await within(detail).findByRole('img', { name: '文件预览' })).toHaveAttribute(
      'src',
      'data:image/png;base64,AAAA',
    );
    expect(bindings.GetLocalFilePreview).toHaveBeenCalledWith('file-image-1');
    await user.click(within(detail).getByRole('button', { name: '打开文件' }));
    await waitFor(() => expect(bindings.OpenLocalFile).toHaveBeenCalledWith('file-image-1'));
    await user.click(within(detail).getByRole('button', { name: '在文件夹中显示' }));
    await waitFor(() => expect(bindings.RevealLocalFile).toHaveBeenCalledWith('file-image-1'));
  });

  it('retries every failed copy for one recipient from the detail', async () => {
    const bindings = installContentBridge([
      makeFileItem({
        transfer_id: 'retry-1',
        direction: 'out',
        delivery_state: 'failed',
        delivery_reason: 'checksum_mismatch',
        name: '重试.bin',
        targets: [
          {
            peer_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            peer_name: '客厅电脑',
            state: 'failed',
            reason: 'checksum_mismatch',
            transfer_ids: ['retry-1', 'retry-2'],
            updated_at_ms: 0,
          },
        ],
      }),
    ]);
    const user = userEvent.setup();
    const { onToast } = renderPage();
    await user.click(await screen.findByRole('button', { name: /重试\.bin/ }));
    const detail = await screen.findByTestId('file-detail');
    await user.click(within(detail).getByRole('button', { name: '重试发给 客厅电脑' }));
    await waitFor(() => {
      expect(bindings.RetryFileTarget).toHaveBeenCalledWith('retry-1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
      expect(bindings.RetryFileTarget).toHaveBeenCalledWith('retry-2', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    });
    expect(bindings.RetryFileTarget).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('已重新发给 客厅电脑，等待对方确认。', 'success'));
  });

  it('cancels an in-flight transfer from its row', async () => {
    const active = makeFileItem({
      transfer_id: 'active-1',
      direction: 'in',
      name: '大文件.bin',
      size_bytes: 8_388_608,
      bytes_done: 1_048_576,
    });
    const bindings = installContentBridge([active]);
    const user = userEvent.setup();
    const { onToast } = renderPage();
    await screen.findByText('大文件.bin');

    await user.click(screen.getByRole('button', { name: '拒收' }));
    await waitFor(() => expect(bindings.CancelTransfer).toHaveBeenCalledWith('active-1'));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('已取消该传输', 'success'));
  });

  it('cancels every group copy of one logical file item', async () => {
    const active = makeFileItem({
      transfer_id: 'active-1',
      transfer_ids: ['active-1', 'active-2'],
      direction: 'out',
      delivery_state: 'sending',
      name: '多副本.bin',
      size_bytes: 8_388_608,
      bytes_done: 1_048_576,
    });
    const bindings = installContentBridge([active]);
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('多副本.bin');
    await user.click(screen.getByRole('button', { name: '取消传输' }));
    await waitFor(() => {
      expect(bindings.CancelTransfer).toHaveBeenCalledWith('active-1');
      expect(bindings.CancelTransfer).toHaveBeenCalledWith('active-2');
    });
  });

  it('cancels every group copy of the chosen recipient', async () => {
    const active = makeFileItem({
      transfer_id: 'active-1',
      transfer_ids: ['active-1', 'active-2'],
      direction: 'out',
      delivery_state: 'sending',
      name: '多副本.bin',
      size_bytes: 8_388_608,
      bytes_done: 1_048_576,
      targets: [
        {
          peer_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          peer_name: '客厅电脑',
          state: 'sending',
          updated_at_ms: 0,
          transfer_ids: ['active-1', 'active-2'],
        },
      ],
    });
    const bindings = installContentBridge([active]);
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('多副本.bin');
    await user.click(screen.getByRole('button', { name: /多副本\.bin/ }));
    const detail = await screen.findByTestId('file-detail');
    await user.click(within(detail).getByRole('button', { name: /取消发给 客厅电脑/ }));
    await waitFor(() => {
      expect(bindings.CancelFileTarget).toHaveBeenCalledWith('active-1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
      expect(bindings.CancelFileTarget).toHaveBeenCalledWith('active-2', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    });
  });

  it('pins and deletes a finished file item with confirmation', async () => {
    const received = makeFileItem({
      transfer_id: 'received-1',
      direction: 'in',
      receive_state: 'received',
      name: '设计稿.zip',
    });
    const bindings = installContentBridge([received]);
    const user = userEvent.setup();
    const { onToast } = renderPage();
    await screen.findByText('设计稿.zip');

    await user.click(screen.getByRole('button', { name: '置顶' }));
    await waitFor(() => expect(bindings.SetFilePinned).toHaveBeenCalledWith('received-1', true));

    await user.click(screen.getByRole('button', { name: '删除记录' }));
    expect(bindings.DeleteFileItem).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: '删除文件记录？' });
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(bindings.DeleteFileItem).toHaveBeenCalledWith('received-1'));
    expect(onToast).toHaveBeenCalledWith('已删除该文件记录', 'success');
  });

  it('asks before deleting a clipboard row and can clear unpinned records', async () => {
    installContentBridge();
    const user = userEvent.setup();
    const onDelete = vi.fn();
    const onClear = vi.fn(async () => undefined);
    const event = makeEvent({ id: 'clip-del', preview: 'delete me' });
    renderPage({}, [event], { history: { onDelete, onClear } });
    await screen.findByText('delete me');

    await user.click(screen.getByRole('button', { name: '删除这条记录' }));
    const dialog = screen.getByRole('dialog', { name: '删除这条记录？' });
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('clip-del'));

    await user.click(screen.getByRole('button', { name: '清空未置顶' }));
    const clearDialog = screen.getByRole('dialog', { name: '清空未置顶的记录？' });
    await user.click(within(clearDialog).getByRole('button', { name: '清空未置顶' }));
    await waitFor(() => expect(onClear).toHaveBeenCalledTimes(1));
  });

  it('resets all content filters after clearing unpinned records', async () => {
    installContentBridge();
    const user = userEvent.setup();
    const onClear = vi.fn(async () => undefined);
    const onQueryChange = vi.fn();
    const onPinnedOnlyChange = vi.fn();
    const onExcludeSensitiveChange = vi.fn();
    const onClearRecipientFilter = vi.fn();
    const onOriginFilterChange = vi.fn();
    const onTimeFilterChange = vi.fn();
    renderPage({}, [makeEvent({ preview: 'keep me', pinned: true })], {
      history: {
        onClear,
        onQueryChange,
        onPinnedOnlyChange,
        onExcludeSensitiveChange,
        onClearRecipientFilter,
        onOriginFilterChange,
        onTimeFilterChange,
        pinnedOnly: true,
        excludeSensitive: true,
        recipientFilterName: '客厅电脑',
        originFilter: '0123456789abcdef0123456789abcdef',
        timeFilter: '7d',
      },
    });
    await screen.findByText('keep me');

    await user.click(screen.getByRole('button', { name: '文本 1' }));
    await user.type(screen.getByRole('searchbox', { name: '搜索内容' }), 'keep');
    await user.click(screen.getByRole('button', { name: '清空未置顶' }));
    const clearDialog = screen.getByRole('dialog', { name: '清空未置顶的记录？' });
    await user.click(within(clearDialog).getByRole('button', { name: '清空未置顶' }));

    await waitFor(() => expect(onClear).toHaveBeenCalledTimes(1));
    expect(onQueryChange).toHaveBeenLastCalledWith('');
    expect(onPinnedOnlyChange).toHaveBeenLastCalledWith(false);
    expect(onExcludeSensitiveChange).toHaveBeenLastCalledWith(false);
    expect(onClearRecipientFilter).toHaveBeenCalled();
    expect(onOriginFilterChange).toHaveBeenLastCalledWith('');
    expect(onTimeFilterChange).toHaveBeenLastCalledWith('all');
    expect(screen.getByRole('searchbox', { name: '搜索内容' })).toHaveValue('');
    expect(screen.getByRole('button', { name: '全部 1' })).toHaveAttribute('aria-current', 'true');
  });

  it('focuses search with /, shows an empty-state reset action, and clears via that action', async () => {
    installContentBridge();
    const user = userEvent.setup();
    const { onQueryChange } = renderPage({}, []);
    await screen.findByText('还没有内容');

    await user.keyboard('/');
    const input = screen.getByRole('searchbox', { name: '搜索内容' });
    expect(input).toHaveFocus();

    await user.type(input, '完全不存在的内容');
    await waitFor(() => expect(onQueryChange).toHaveBeenLastCalledWith('完全不存在的内容'));
    expect(await screen.findByText('没有找到匹配的内容。')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '清除搜索与筛选' }));
    await waitFor(() => expect(onQueryChange).toHaveBeenLastCalledWith(''));
    expect(input).toHaveValue('');
    expect((input as HTMLInputElement).value).toBe('');
  });

  it('keeps the search field and filters on one fluid row and clears from the reserved trailing slot', async () => {
    installContentBridge();
    const user = userEvent.setup();
    renderPage({}, [makeEvent({ id: 'clip-search-clear', preview: '可以搜索的内容' })]);
    await screen.findByText('可以搜索的内容');

    const input = screen.getByRole('searchbox', { name: '搜索内容' });
    const searchField = input.closest('label');
    // The search field shrinks with the row instead of jumping to its own line.
    expect(searchField).toHaveClass('flex-[1_1_200px]', 'min-w-[140px]', 'max-w-[430px]');
    expect(searchField?.parentElement).toHaveClass('flex-nowrap');
    expect(searchField?.nextElementSibling).toHaveClass('flex-nowrap');
    expect(screen.queryByRole('button', { name: '清除搜索' })).not.toBeInTheDocument();

    await user.type(input, '可以搜索');
    const clear = screen.getByRole('button', { name: '清除搜索' });
    expect(clear).toBeVisible();

    await user.click(clear);
    expect(input).toHaveValue('');
    expect(screen.queryByRole('button', { name: '清除搜索' })).not.toBeInTheDocument();
  });

  it('opens the detail in a right-side dialog and keeps the list full width', async () => {
    installContentBridge([
      makeFileItem({
        transfer_id: 'file-drawer',
        direction: 'in',
        receive_state: 'received',
        name: '设计稿.zip',
        local_path: '/Users/me/Downloads/设计稿.zip',
      }),
    ]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /设计稿.zip/ }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const detail = within(dialog).getByTestId('file-detail');
    expect(within(detail).getByRole('heading', { name: '设计稿.zip' })).toBeInTheDocument();

    // The list keeps the full width: no inline two-column grid while the sheet is open.
    const timeline = screen.getByRole('region', { name: '内容流' });
    expect(timeline.parentElement).not.toHaveClass('grid-cols-[minmax(520px,1fr)_640px]');
    expect(timeline.contains(detail)).toBe(false);
    // Focus moves into the sheet and Escape closes it.
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByTestId('file-detail')).not.toBeInTheDocument();
  });

  it('closes the file detail dialog with Escape', async () => {
    installContentBridge([
      makeFileItem({
        transfer_id: 'file-esc',
        direction: 'in',
        receive_state: 'received',
        name: '设计稿.zip',
        local_path: '/Users/me/Downloads/设计稿.zip',
      }),
    ]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /设计稿.zip/ }));
    expect(await screen.findByTestId('file-detail')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('file-detail')).not.toBeInTheDocument());
  });
});
