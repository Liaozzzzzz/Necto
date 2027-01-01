import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DetailPanelView as DetailPanel } from '@/pages/content/components/detail-panel';
import { makeDetail, makeEvent, makeFileItem } from '@/test/fixtures';
import type { DesktopDelivery, HistoryDetail } from '@/lib/types';
import { formatDateTime } from '@/lib/format';

function renderPanel(
  detail: HistoryDetail,
  deliveries: DesktopDelivery[] = [],
  opts: {
    onShare?: (id: string) => void;
    onDelete?: (id: string) => void | Promise<void>;
    onRetryDelivery?: (eventID: string, peerID: string) => void;
    onFilterRecipient?: (peerID: string, peerName: string) => void;
    localDeviceId?: string;
    originLabels?: Record<string, string>;
  } = {},
) {
  const handlers = {
    onClose: vi.fn(),
    onApply: vi.fn(),
    onShare: opts.onShare,
    onTogglePin: vi.fn(),
    onDelete: opts.onDelete ?? (() => undefined),
    onRetryDelivery: opts.onRetryDelivery ?? (() => undefined),
    onFilterRecipient: opts.onFilterRecipient ?? (() => undefined),
  };
  render(
    <DetailPanel
      kind="clip"
      detail={detail}
      detailLoading={false}
      deliveries={deliveries}
      localDeviceId={opts.localDeviceId}
      originLabels={opts.originLabels}
      {...handlers}
    />,
  );
  return handlers;
}

describe('DetailPanel clipboard previews', () => {
  it('uses the list content category in the detail eyebrow and type field', () => {
    renderPanel(makeDetail({ ...makeEvent({ preview: '#c85a3e' }), text: '#c85a3e' }), []);
    expect(screen.getByText(/颜色 · /)).toBeInTheDocument();
    expect(screen.queryByText(/文本 · /)).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '基础信息' })).getByText('颜色')).toBeInTheDocument();
  });

  it('uses the list icon tone in the header and drops the old put-back hint', () => {
    renderPanel(makeDetail({ ...makeEvent({ kind: 1, preview: '网页内容' }), text: '' }), []);
    const heading = screen.getByRole('heading', { name: '网页内容' });
    expect(heading.previousElementSibling).toHaveClass('bg-info-soft', 'text-info');
    expect(screen.queryByText(/只会写入系统剪贴板/)).not.toBeInTheDocument();
  });

  it('shows 无法预览 inside Content preview when no content representation is available', () => {
    renderPanel(makeDetail({ ...makeEvent({ kind: 4, preview: '' }), text: '' }), []);
    const preview = screen.getByRole('region', { name: '内容预览' });
    expect(within(preview).getByText('无法预览')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '（空白内容）' })).toBeInTheDocument();
  });

  it('renders a colour swatch and its value inside Content preview', () => {
    renderPanel(makeDetail({ ...makeEvent({ preview: '#c85a3e' }), text: '#c85a3e' }), []);
    const preview = screen.getByRole('region', { name: '内容预览' });
    const swatch = within(preview).getByTestId('clip-detail-color-swatch');
    expect(swatch).toHaveStyle({ backgroundColor: '#c85a3e' });
    expect(within(preview).getByText('#c85a3e')).toBeInTheDocument();
  });

  it('renders a PNG preview from the on-demand event content', () => {
    const event = makeEvent({ id: '019b3dc0-0000-7000-8000-0000000000a3', kind: 3, preview: '' });
    const detail = makeDetail({ ...event, text: '', content_base64: 'iVBORw0KGgo=' });
    renderPanel(detail);
    const image = screen.getByRole('img', { name: '剪贴板图片预览' });
    expect(image).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
  });

  it('renders HTML only inside a scriptless, CSP-restricted sandbox and formats its source', async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: '019b3dc0-0000-7000-8000-0000000000a4', kind: 1, preview: '' });
    const detail = makeDetail({ ...event, text: '', content_base64: 'PHA+aGVsbG8gPGI+cmljaDwvYj48L3A+' });
    renderPanel(detail);
    const frame = screen.getByTitle('网页内容预览');
    // Same-origin only for height measurement; scripts stay blocked.
    expect(frame).toHaveAttribute('sandbox', 'allow-same-origin');
    expect(frame).toHaveAttribute('scrolling', 'auto');
    expect(frame.className).toContain('min-h-[120px]');
    expect(frame.classList.contains('h-[320px]')).toBe(false);
    expect(frame.className).not.toContain('max-h-[320px]');
    expect(frame.className).toContain('overflow-y-auto');
    expect(frame.getAttribute('srcdoc')).toContain('hello <b>rich</b>');
    expect(frame.getAttribute('srcdoc')).toContain("default-src 'none'");
    await user.click(screen.getByText('查看网页源代码'));
    const source = screen.getByText(/hello <b>rich<\/b>/);
    expect(source.tagName).toBe('PRE');
    expect(source.textContent).toBe('<p>\n  hello <b>rich</b>\n</p>');
  });

  it('shows RTF source text when available', () => {
    const event = makeEvent({ id: '019b3dc0-0000-7000-8000-0000000000a5', kind: 2, preview: '' });
    const detail = makeDetail({ ...event, text: '', content_base64: 'e1xydGYxIGhlbGxvfQ==' });
    renderPanel(detail);
    expect(screen.getByText('{\\rtf1 hello}')).toBeInTheDocument();
  });
});

describe('DetailPanel clipboard delivery ledger', () => {
  it('keeps only direction and aggregate state in the summary row', () => {
    const local = '11111111111111111111111111111111';
    const detail = makeDetail({
      ...makeEvent({ origin: local, pinned: true, sent_to_device: true, preview: 'summary' }),
      text: 'summary',
    });
    const rows: DesktopDelivery[] = [
      { peer_id: '11111111111111111111111111111111', peer_name: '客厅电脑', state: 'delivered', updated_at_ms: 1 },
      { peer_id: '22222222222222222222222222222222', peer_name: '书房手机', state: 'failed', updated_at_ms: 2 },
    ];
    renderPanel(detail, rows, { localDeviceId: local });

    const summary = screen.getByTestId('content-detail-summary');
    expect(within(summary).getByText('发送')).toBeInTheDocument();
    expect(within(summary).getByText('部分送达')).toBeInTheDocument();
    expect(within(summary).getByText('1/2')).toBeInTheDocument();
    expect(within(summary).queryByText('已置顶')).not.toBeInTheDocument();
    expect(within(summary).queryByText('敏感')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消置顶' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('content-detail-actions')).toBeInTheDocument();
  });

  it('uses the shared delivery and basic-info section labels for clipboard records', () => {
    const detail = makeDetail({ text: 'shared sections' });
    renderPanel(detail, [
      {
        peer_id: '11111111111111111111111111111111',
        peer_name: '客厅电脑',
        state: 'delivered',
        updated_at_ms: 1,
      },
    ]);

    expect(screen.getByRole('region', { name: '投递状态' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '基础信息' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '内容预览' })).toBeInTheDocument();
    expect(screen.queryByText('DELIVERIES · 发送状态')).not.toBeInTheDocument();
    expect(screen.queryByText('按收件人查看状态')).not.toBeInTheDocument();
    const panel = screen.getByTestId('clip-detail');
    // Primary actions close the panel in their own bar after the content.
    const footer = panel.querySelector('footer');
    expect(footer).not.toBeNull();
    const rail = within(footer as HTMLElement).getByTestId('content-detail-actions');
    expect(within(rail).getByRole('button', { name: '放回剪贴板' })).toBeInTheDocument();
  });

  it('shows per-recipient state, last change time and action or placeholder', () => {
    const event = makeEvent({ id: '019b3dc0-0000-7000-8000-0000000000a6', preview: 'synced' });
    const detail = makeDetail({ ...event, text: 'synced' });
    const rows: DesktopDelivery[] = [
      {
        peer_id: '11111111111111111111111111111111',
        peer_name: '客厅电脑',
        state: 'delivered',
        updated_at_ms: 1_766_000_001_000,
        retry_count: 1,
        route_transport: 'lan',
        route_state: 'connected',
        last_route_transport: 'lan',
      },
      {
        peer_id: '22222222222222222222222222222222',
        peer_name: '书房手机',
        state: 'failed',
        retry_count: 3,
        updated_at_ms: 0,
        reason: '',
        last_error: 'no applier',
      },
    ];
    renderPanel(detail, rows);
    expect(screen.getByText('时间')).toBeInTheDocument();
    expect(screen.getByText('操作')).toBeInTheDocument();
    expect(screen.getByText('客厅电脑')).toBeInTheDocument();
    expect(screen.getByText('已送达')).toBeInTheDocument();
    expect(screen.queryByText('no applier')).not.toBeInTheDocument();
    // A delivered recipient has no action: the last column shows a dash.
    const deliveredRow = screen.getByText('客厅电脑').closest('tr') as HTMLElement;
    expect(within(deliveredRow).getByText('已送达')).toBeInTheDocument();
    expect(within(deliveredRow).getByText(formatDateTime(1_766_000_001_000))).toBeInTheDocument();
    expect(within(deliveredRow).getByText('-')).toBeInTheDocument();
    // A failed recipient keeps its retry action; an unknown time shows a dash.
    const failedRow = screen.getByText('书房手机').closest('tr') as HTMLElement;
    expect(within(failedRow).getByRole('button', { name: '重试发给 书房手机' })).toBeInTheDocument();
    expect(within(failedRow).getByText('—')).toBeInTheDocument();
  });

  it('shows a stored sensitive receipt as received, without offering a retry', () => {
    const event = makeEvent({ id: '019b3dc0-0000-7000-8000-0000000000a9', preview: 'sensitive' });
    const detail = makeDetail({ ...event, text: 'sensitive', sensitive: true });
    const rows: DesktopDelivery[] = [
      {
        peer_id: '55555555555555555555555555555555',
        peer_name: '客厅电脑',
        state: 'delivered',
        retry_count: 0,
        updated_at_ms: 1_766_000_001_000,
        copies: {
          group: {
            state: 'delivered',
            updated_at_ms: 1_766_000_001_000,
            reason: 'sensitive: stored; manual confirmation required',
          },
        },
      },
    ];
    renderPanel(detail, rows);
    expect(within(screen.getByTestId('content-detail-summary')).getByText('已送达')).toBeInTheDocument();
    expect(screen.queryByText('敏感内容已送达；等待对方在历史中手动放回剪贴板。')).not.toBeInTheDocument();
    expect(screen.queryByText(/manual confirmation/)).not.toBeInTheDocument();
    expect(screen.queryByText(/尝试 1 次/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^重试/ })).not.toBeInTheDocument();
  });

  it('retries only the chosen recipient', async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: '019b3dc0-0000-7000-8000-0000000000a7', preview: 'retry' });
    const detail = makeDetail({ ...event, text: 'retry' });
    const rows: DesktopDelivery[] = [
      {
        peer_id: '33333333333333333333333333333333',
        peer_name: '客厅电脑',
        state: 'failed',
        retry_count: 2,
        updated_at_ms: 0,
        last_error: 'offline',
      },
    ];
    const retry = vi.fn();
    renderPanel(detail, rows, { onRetryDelivery: retry });
    await user.click(screen.getByRole('button', { name: '重试发给 客厅电脑' }));
    expect(retry).toHaveBeenCalledWith(event.id, rows[0].peer_id);
  });

  it('offers retry only for queued, sent and failed clipboard copies', () => {
    const rows: DesktopDelivery[] = [
      { peer_id: '11111111111111111111111111111111', peer_name: '待发送设备', state: 'pending', updated_at_ms: 0 },
      { peer_id: '22222222222222222222222222222222', peer_name: '发送中设备', state: 'sending', updated_at_ms: 0 },
      { peer_id: '33333333333333333333333333333333', peer_name: '过期设备', state: 'expired', updated_at_ms: 0 },
      { peer_id: '44444444444444444444444444444444', peer_name: '已取消设备', state: 'cancelled', updated_at_ms: 0 },
      {
        peer_id: '55555555555555555555555555555555',
        peer_name: '部分过期设备',
        state: 'partial_expired',
        updated_at_ms: 0,
      },
    ];
    renderPanel(makeDetail({ text: 'retry rules' }), rows);
    expect(screen.getByRole('button', { name: '重试发给 待发送设备' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试发给 发送中设备' })).toBeInTheDocument();
    for (const name of ['过期设备', '已取消设备', '部分过期设备']) {
      expect(screen.queryByRole('button', { name: `重试发给 ${name}` })).not.toBeInTheDocument();
    }
  });

  it('offers a recipient filter from a delivery ledger row', async () => {
    const user = userEvent.setup();
    const event = makeEvent({ id: '019b3dc0-0000-7000-8000-0000000000a8', preview: 'filter me' });
    const detail = makeDetail({ ...event, text: 'filter me' });
    const rows: DesktopDelivery[] = [
      {
        peer_id: '44444444444444444444444444444444',
        peer_name: '客厅电脑',
        state: 'delivered',
        updated_at_ms: 1_766_000_001_000,
        retry_count: 1,
      },
    ];
    const filter = vi.fn();
    renderPanel(detail, rows, { onFilterRecipient: filter });
    await user.click(screen.getByRole('button', { name: '客厅电脑' }));
    expect(filter).toHaveBeenCalledWith(rows[0].peer_id, '客厅电脑');
  });
});

describe('DetailPanel clipboard details and actions', () => {
  it('shows sensitive and degraded notices and uses the manual share action', async () => {
    const detail = makeDetail({
      kind: 1,
      sensitive: true,
      sensitive_rule: 'password_field',
      degraded_from: 1,
      text: 'password = hidden',
    });
    const onShare = vi.fn();
    renderPanel(detail, [], { onShare });
    expect(screen.getByText(/敏感内容：默认只保存在本机/)).toBeInTheDocument();
    expect(screen.getAllByText(/格式已转换/).length).toBeGreaterThan(0);
    // The sensitive notice sits above everything else, including Basic info.
    const notice = screen.getByText(/敏感内容：默认只保存在本机/).closest('[role="note"]') as HTMLElement;
    const basicInfo = screen.getByRole('region', { name: '基础信息' });
    expect(notice.compareDocumentPosition(basicInfo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(screen.getByTestId('content-detail-summary')).queryByText('敏感')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /确认发送/ }));
    expect(onShare).toHaveBeenCalledWith(detail.id);
  });

  it('lets a locally created clipboard record be sent again', async () => {
    const local = '11111111111111111111111111111111';
    const detail = makeDetail({ origin: local, text: 'send me again' });
    const onShare = vi.fn();
    renderPanel(detail, [], { onShare, localDeviceId: local });
    await userEvent.click(screen.getByRole('button', { name: '再次发送' }));
    expect(onShare).toHaveBeenCalledWith(detail.id);
  });

  it('does not offer resend for content received from another device', () => {
    const local = '11111111111111111111111111111111';
    const remote = '22222222222222222222222222222222';
    const detail = makeDetail({ origin: remote, text: 'from phone' });
    renderPanel(detail, [], { onShare: vi.fn(), localDeviceId: local });
    expect(screen.queryByRole('button', { name: '再次发送' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认发送' })).not.toBeInTheDocument();
  });

  it('keeps content actions in the bottom bar and pin/delete in the header toolbar', () => {
    const detail = makeDetail({ sensitive: true, text: 'password = hidden' });
    renderPanel(detail, [], { onShare: vi.fn() });
    const apply = screen.getByRole('button', { name: '放回剪贴板' });
    const rail = screen.getByTestId('content-detail-actions');
    const share = within(rail).getByRole('button', { name: '确认发送' });

    for (const button of [apply, share]) {
      expect(button).toHaveClass('whitespace-nowrap');
    }
    expect(apply).toHaveClass('flex-1');
    expect(apply.parentElement).toBe(rail);
    expect(share.parentElement).toBe(rail);

    // The action bar sits after the body; pin/delete stay in the header toolbar.
    const panel = screen.getByTestId('clip-detail');
    const header = panel.querySelector('header') as HTMLElement;
    expect(header.contains(rail)).toBe(false);
    expect(header).toHaveClass('border-b');
    expect(within(header).getByRole('button', { name: '关闭详情' })).toBeInTheDocument();
    const utilities = within(header).getByTestId('content-detail-utilities');
    const pin = within(utilities).getByRole('button', { name: '置顶' });
    const remove = within(utilities).getByRole('button', { name: '删除这条记录' });
    expect(rail.contains(utilities)).toBe(false);
    expect(rail.contains(pin)).toBe(false);
    expect(rail.contains(remove)).toBe(false);
    expect(pin).toHaveAttribute('aria-pressed', 'false');
  });

  it('labels source devices with names', () => {
    const local = '11111111111111111111111111111111';
    const remote = '22222222222222222222222222222222';
    const event = makeEvent({ origin: remote, preview: 'from phone' });
    const detail = makeDetail({ ...event, text: 'from phone' });
    renderPanel(detail, [], {
      originLabels: { [local]: '书房电脑', [remote]: '书房手机' },
      localDeviceId: local,
    });
    const basicInfo = screen.getByRole('region', { name: '基础信息' });
    expect(within(basicInfo).getByText('书房手机')).toBeInTheDocument();
    expect(screen.queryByText(/书房手机 · /)).not.toBeInTheDocument();
  });

  it('shows 本机 for the local source instead of a device name', () => {
    const local = '11111111111111111111111111111111';
    const event = makeEvent({ origin: local });
    renderPanel(makeDetail({ ...event, text: 'local' }), [], {
      originLabels: { [local]: '书房电脑' },
      localDeviceId: local,
    });
    const basicInfo = screen.getByRole('region', { name: '基础信息' });
    expect(within(basicInfo).getByText('本机')).toBeInTheDocument();
    expect(screen.queryByText(/本机 · /)).not.toBeInTheDocument();
  });

  it('asks before deleting the selected clipboard record from its detail pane', async () => {
    const user = userEvent.setup();
    const event = makeEvent({
      id: '019b3dc0-0000-7000-8000-0000000000b2',
      preview: 'delete detail',
    });
    const detail = makeDetail({ ...event, text: 'delete detail' });
    const onDelete = vi.fn();
    renderPanel(detail, [], { onDelete });

    await user.click(screen.getByRole('button', { name: '删除这条记录' }));
    expect(onDelete).not.toHaveBeenCalled();

    const dialog = screen.getByRole('dialog', { name: '删除这条记录？' });
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith(event.id));
  });
});

it('clears an open clipboard delete confirmation when the shared component switches to a file', async () => {
  const user = userEvent.setup();
  const detail = makeDetail({ text: 'delete before switching' });
  const handlers = {
    onClose: vi.fn(),
    onApply: vi.fn(),
    onTogglePin: vi.fn(),
    onDelete: vi.fn(),
    onRetryDelivery: vi.fn(),
    onFilterRecipient: vi.fn(),
  };
  const view = render(<DetailPanel kind="clip" detail={detail} detailLoading={false} deliveries={[]} {...handlers} />);
  await user.click(screen.getByRole('button', { name: '删除这条记录' }));
  expect(screen.getByRole('dialog', { name: '删除这条记录？' })).toBeInTheDocument();

  view.rerender(
    <DetailPanel
      kind="file"
      item={makeFileItem({ direction: 'in', receive_state: 'received' })}
      onClose={vi.fn()}
      onCancel={vi.fn()}
      onCancelTarget={vi.fn()}
      onTogglePin={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});
