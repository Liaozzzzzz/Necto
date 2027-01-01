import type { QueueDetail, QueueItem } from '@necto/web-shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DashboardData } from '@/lib/types';
import { fetchQueueDetail } from '@/lib/api';
import { QueuePage } from '@/pages/queue';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, fetchQueueDetail: vi.fn() };
});

afterEach(() => {
  vi.clearAllMocks();
});

function makeItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    envelope_id: 1,
    thread_id: 'aa'.repeat(16),
    envelope_count: 1,
    msg_id: 'aa'.repeat(16),
    sender: 'bb'.repeat(16),
    sender_name: 'Alice 的 MacBook',
    epoch: 1,
    body_type: 0x10,
    state: 0,
    sent_at_ms: 1_766_000_000_000,
    expires_at_ms: null,
    received_at_ms: 1_766_000_000_000,
    body_len: 128,
    recipient_count: 2,
    queued: 2,
    delivered: 0,
    acked: 0,
    rejected: 0,
    ...overrides,
  };
}

function makeData(queue: QueueItem[]): DashboardData {
  return {
    status: {
      version: 'test',
      now_ms: 1_766_000_000_000,
      started_at_ms: 1_766_000_000_000,
      uptime_ms: 60_000,
      queue: {
        pending: 0,
        delivered: 0,
        acked: 0,
        rejected: 0,
        active_envelopes: queue.length,
        expired_envelopes: 0,
        total_envelopes: queue.length,
      },
      storage: {
        used_bytes: 0,
        quota_bytes: 0,
        chunk_bytes: 0,
        chunk_count: 0,
        envelope_bytes: 0,
        envelope_count: 0,
      },
      devices: { total: 0, active: 0, online: 0, revoked: 0, web: 0 },
      audit: { last_24h: 0 },
    },
    devices: [],
    queue,
    audit: [],
  };
}

describe('QueuePage', () => {
  it('shows delivered progress and a terminal status once every recipient acked transport delivery', () => {
    render(<QueuePage data={makeData([makeItem({ queued: 0, delivered: 2 })])} />);
    expect(screen.getByText('2 / 2 已送达')).toBeInTheDocument();
    expect(screen.getByText('全部送达')).toBeInTheDocument();
    expect(screen.getByText('Alice 的 MacBook')).toBeInTheDocument();
    expect(screen.queryByText('活跃')).not.toBeInTheDocument();
    expect(screen.queryByText('0 / 2 已确认')).not.toBeInTheDocument();
  });

  it('distinguishes waiting, in-flight and expired envelopes', () => {
    render(
      <QueuePage
        data={makeData([
          makeItem({ envelope_id: 1, queued: 2 }),
          makeItem({ envelope_id: 2, queued: 1, delivered: 1 }),
          makeItem({
            envelope_id: 3,
            state: 1,
            recipient_count: 0,
            queued: 0,
            delivered: 0,
          }),
        ])}
      />,
    );
    const table = screen.getByRole('table');
    expect(within(table).getByText('等待投递')).toBeInTheDocument();
    expect(within(table).getByText('投递中')).toBeInTheDocument();
    expect(within(table).getByText('1 / 2 已送达')).toBeInTheDocument();
    expect(within(table).getByText('已过期')).toBeInTheDocument();
  });

  it('still treats application-level acks as confirmation', () => {
    render(<QueuePage data={makeData([makeItem({ state: 2, queued: 0, delivered: 0, acked: 2 })])} />);
    expect(screen.getByText('全部确认')).toBeInTheDocument();
    expect(screen.getByText('2 / 2 已送达')).toBeInTheDocument();
  });

  it('falls back to a placeholder when the sender has no member name', () => {
    render(<QueuePage data={makeData([makeItem({ sender_name: '' })])} />);
    expect(screen.getByText('未命名设备')).toBeInTheDocument();
    expect(screen.getByTitle('bb'.repeat(16))).toHaveTextContent('设备 bbbbbbbbbb…');
  });

  it('shows one 文件发送 row and per-device 受理/完成 operations', async () => {
    const item = makeItem({
      envelope_id: 77,
      body_type: 0x20,
      envelope_count: 3,
      thread_id: '77'.repeat(16),
      recipient_count: 1,
      queued: 0,
      delivered: 1,
      sender_name: 'Alice',
    });
    vi.mocked(fetchQueueDetail).mockResolvedValueOnce({
      envelope: item,
      recipients: [
        {
          device_id: 'dd'.repeat(16),
          name: 'Bob Mac',
          platform: 1,
          steps: [
            {
              envelope_id: 77,
              message_type: 0x20,
              state: 1,
              sent_at_ms: 1,
              delivered_at_ms: 2,
              acked_at_ms: null,
            },
            {
              envelope_id: 78,
              message_type: 0x21,
              state: 1,
              sent_at_ms: 3,
              delivered_at_ms: 4,
              acked_at_ms: null,
            },
            {
              envelope_id: 79,
              message_type: 0x23,
              state: 1,
              sent_at_ms: 5,
              delivered_at_ms: 6,
              acked_at_ms: null,
            },
          ],
        },
      ],
      events: [
        {
          at_ms: 1,
          kind: 'queued',
          message_type: 0x20,
          detail: '已写入服务器持久队列，等待接收设备领取',
        },
        {
          at_ms: 2,
          kind: 'delivered',
          message_type: 0x20,
          device_id: 'dd'.repeat(16),
          device_name: 'Bob Mac',
          detail: '设备已收到文件投递',
        },
        {
          at_ms: 4,
          kind: 'accepted',
          message_type: 0x21,
          device_id: 'dd'.repeat(16),
          device_name: 'Bob Mac',
          detail: '设备已受理文件投递',
        },
        {
          at_ms: 6,
          kind: 'completed',
          message_type: 0x23,
          device_id: 'dd'.repeat(16),
          device_name: 'Bob Mac',
          detail: '设备已完成文件接收',
        },
      ],
    });
    const user = userEvent.setup();
    render(<QueuePage data={makeData([item])} />);
    expect(screen.getByText('文件发送')).toBeInTheDocument();
    expect(screen.queryByText('文件受理')).not.toBeInTheDocument();
    expect(screen.queryByText('共 3 条协议消息')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /投递进度和记录/ }));
    const dialog = await screen.findByRole('dialog', { name: /文件发送/ });
    await within(dialog).findByText('Bob Mac');
    expect(within(dialog).getByRole('heading', { name: '文件发送' })).toBeInTheDocument();
    expect(within(dialog).getByText('已受理')).toBeInTheDocument();
    expect(within(dialog).getByText('已完成')).toBeInTheDocument();
    expect(within(dialog).queryByText('文件受理')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('文件完成')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /投递记录/ }));
    expect(within(dialog).getByText('已写入服务器持久队列，等待接收设备领取')).toBeInTheDocument();
    expect(within(dialog).getByText('设备已收到文件投递')).toBeInTheDocument();
    expect(within(dialog).getByText('设备已受理文件投递')).toBeInTheDocument();
    expect(within(dialog).getByText('设备已完成文件接收')).toBeInTheDocument();
    expect(within(dialog).getAllByText(/已写入服务器持久队列/)).toHaveLength(1);
  });

  it('opens per-device progress and its detailed log from the progress cell', async () => {
    const item = makeItem({
      envelope_id: 42,
      msg_id: 'cc'.repeat(16),
      queued: 1,
      delivered: 1,
    });
    const detail: QueueDetail = {
      envelope: item,
      recipients: [
        {
          device_id: 'dd'.repeat(16),
          name: 'Bob Mac',
          platform: 1,
          steps: [
            {
              envelope_id: 42,
              message_type: 0x10,
              state: 1,
              sent_at_ms: 1_766_000_000_000,
              delivered_at_ms: 1_766_000_001_000,
              acked_at_ms: null,
            },
          ],
        },
        {
          device_id: 'ee'.repeat(16),
          name: 'Carol Phone',
          platform: 3,
          steps: [
            {
              envelope_id: 42,
              message_type: 0x10,
              state: 0,
              sent_at_ms: 1_766_000_000_000,
              delivered_at_ms: null,
              acked_at_ms: null,
            },
          ],
        },
      ],
      events: [
        {
          at_ms: 1_766_000_000_000,
          kind: 'queued',
          message_type: 0x10,
          detail: '已写入服务器持久队列，等待收件设备领取',
        },
        {
          at_ms: 1_766_000_001_000,
          kind: 'delivered',
          message_type: 0x10,
          device_id: 'dd'.repeat(16),
          device_name: 'Bob Mac',
          detail: '设备通过 DeliveredAck 确认收到并持久化',
        },
      ],
    };
    vi.mocked(fetchQueueDetail).mockResolvedValueOnce(detail);
    const user = userEvent.setup();
    const { container } = render(<QueuePage data={makeData([item])} />);

    await user.click(screen.getByRole('button', { name: /投递进度和记录/ }));
    expect(fetchQueueDetail).toHaveBeenCalledWith(42, expect.any(AbortSignal));

    const dialog = await screen.findByRole('dialog', { name: /剪贴板片段/ });
    // The dialog is portaled to document.body, so transformed page containers
    // cannot shrink its fixed overlay to the queue content area.
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    expect(within(dialog).getByText('Bob Mac')).toBeInTheDocument();
    expect(within(dialog).getByText('Carol Phone')).toBeInTheDocument();
    expect(within(dialog).getByText('投递中')).toBeInTheDocument();
    expect(within(dialog).getByText(/^送达 /)).toBeInTheDocument();

    const logButton = within(dialog).getByRole('button', { name: /投递记录/ });
    expect(logButton).toHaveAttribute('aria-expanded', 'false');
    await user.click(logButton);
    expect(logButton).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog).getByText('设备通过 DeliveredAck 确认收到并持久化')).toBeInTheDocument();
    expect(within(dialog).getByText('入队')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '关闭投递进度窗口' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
