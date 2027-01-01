import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DetailPanelView as DetailPanel } from '@/pages/content/components/detail-panel';
import { makeFileItem } from '@/test/fixtures';
import type { DesktopFileTarget, FileHistoryItem } from '@/lib/types';
import { formatDateTime } from '@/lib/format';

function renderPanel(
  item: FileHistoryItem,
  opts: {
    onCancel?: (item: FileHistoryItem) => void;
    onCancelTarget?: (
      item: FileHistoryItem,
      target: FileHistoryItem['targets'] extends (infer T)[] | undefined ? T : never,
    ) => void;
    onTogglePin?: (item: FileHistoryItem) => void;
    onDelete?: (item: FileHistoryItem) => void;
    onCopyPath?: (item: FileHistoryItem) => void;
    onOpenFile?: (item: FileHistoryItem) => void;
    onRevealFile?: (item: FileHistoryItem) => void;
    onRetryTarget?: (item: FileHistoryItem, target: DesktopFileTarget) => void;
    preview?: string | null;
  } = {},
) {
  const handlers = {
    onClose: vi.fn(),
    onCancel: opts.onCancel ?? (() => undefined),
    onCancelTarget: opts.onCancelTarget ?? (() => undefined),
    onTogglePin: opts.onTogglePin ?? (() => undefined),
    onDelete: opts.onDelete ?? (() => undefined),
  };
  if (opts.preview !== undefined) {
    Object.defineProperty(window, 'go', {
      configurable: true,
      value: {
        main: {
          DesktopApp: {
            GetLocalFilePreview: vi.fn(async () => opts.preview ?? ''),
          },
        },
      },
    });
  }
  const view = render(
    <DetailPanel
      kind="file"
      item={item}
      onCopyPath={opts.onCopyPath}
      onOpenFile={opts.onOpenFile}
      onRevealFile={opts.onRevealFile}
      onRetryTarget={opts.onRetryTarget}
      {...handlers}
    />,
  );
  return { ...view, ...handlers };
}

afterEach(() => {
  Reflect.deleteProperty(window, 'go');
  Reflect.deleteProperty(window, 'runtime');
});

describe('DetailPanel file details', () => {
  it('shows received files saved paths without a separate failure-reason card', () => {
    const failed = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000100',
      direction: 'in',
      receive_state: 'failed',
      name: '合同.docx',
      size_bytes: 512_000,
      bytes_done: 100_000,
      sender: 'abcdef0123456789abcdef0123456789',
      sender_name: '设计室 Mac',
      error: 'receiver reported failure: disk full',
    });
    renderPanel(failed);
    expect(screen.getByRole('heading', { name: '合同.docx' })).toBeInTheDocument();
    expect(screen.queryByText('失败原因')).not.toBeInTheDocument();
    expect(screen.queryByText(/disk full/)).not.toBeInTheDocument();
    expect(screen.getByText('来自 设计室 Mac')).toBeInTheDocument();

    const received = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000101',
      direction: 'in',
      receive_state: 'received',
      name: '设计稿.zip',
      local_path: '/Users/me/Downloads/设计稿.zip',
    });
    renderPanel(received);
    expect(screen.getByRole('heading', { name: '设计稿.zip' })).toBeInTheDocument();
    expect(screen.getByText('/Users/me/Downloads/设计稿.zip')).toBeInTheDocument();
  });

  it('shows per-recipient targets and cancels only the chosen target', async () => {
    const user = userEvent.setup();
    const item = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000111',
      direction: 'out',
      delivery_state: 'sending',
      targets: [
        { peer_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', peer_name: '客厅电脑', state: 'sending', updated_at_ms: 0 },
        { peer_id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', peer_name: '书房手机', state: 'delivered', updated_at_ms: 0 },
      ],
    });
    const onCancelTarget = vi.fn();
    renderPanel(item, { onCancelTarget });
    const table = screen.getByRole('table', { name: '投递状态' });
    expect(within(table).getByText('客厅电脑')).toBeInTheDocument();
    expect(within(table).getByText('书房手机')).toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: /取消发给 客厅电脑/ }));
    expect(onCancelTarget).toHaveBeenCalledWith(item, item.targets![0]);
  });

  it('declines an in-flight incoming transfer from its detail', async () => {
    const user = userEvent.setup();
    const active = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000102',
      direction: 'in',
      delivery_state: 'sending',
      name: '大文件.bin',
      size_bytes: 8_388_608,
      bytes_done: 1_048_576,
    });
    const onCancel = vi.fn();
    renderPanel(active, { onCancel });
    expect(screen.getByText(/已传输 1\.0 MB \/ 8\.0 MB/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '拒收 大文件.bin' }));
    expect(onCancel).toHaveBeenCalledWith(active);
  });

  it('uses per-recipient cancel instead of a standalone detail cancel for outgoing transfers', async () => {
    const user = userEvent.setup();
    const active = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000109',
      direction: 'out',
      delivery_state: 'sending',
      name: '发送中.bin',
      size_bytes: 8_388_608,
      bytes_done: 1_048_576,
      targets: [
        {
          peer_id: 'cccccccccccccccccccccccccccccccc',
          peer_name: '客厅电脑',
          state: 'sending',
          updated_at_ms: 0,
        },
      ],
    });
    const onCancel = vi.fn();
    const onCancelTarget = vi.fn();
    renderPanel(active, { onCancel, onCancelTarget });
    expect(screen.queryByRole('button', { name: '取消传输 发送中.bin' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /取消发给 客厅电脑/ }));
    expect(onCancelTarget).toHaveBeenCalledWith(active, active.targets![0]);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('shows terminal states without raw protocol tokens or reason notes', () => {
    const failedCancel = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000108',
      direction: 'in',
      receive_state: 'cancelled',
      name: '校验失败.bin',
      error: 'checksum_mismatch',
    });
    renderPanel(failedCancel);
    expect(screen.getByText('已取消')).toBeInTheDocument();
    expect(screen.queryByText(/文件完整性校验失败/)).not.toBeInTheDocument();
    expect(screen.queryByText(/checksum_mismatch/)).not.toBeInTheDocument();

    const declined = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-00000000010a',
      direction: 'in',
      receive_state: 'declined',
      name: '拒收文件.bin',
      error: 'recipient_declined',
    });
    renderPanel(declined);
    expect(screen.getByText('已拒收')).toBeInTheDocument();
    expect(screen.queryByText('接收方拒绝了文件')).not.toBeInTheDocument();
    expect(screen.queryByText(/recipient_declined/)).not.toBeInTheDocument();
  });

  it('keeps terminal recipients free of reason prose and raw protocol tokens', () => {
    const item = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-00000000010b',
      direction: 'out',
      delivery_state: 'declined',
      delivery_reason: 'recipient_declined',
      error: 'cancelled',
      targets: [
        {
          peer_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          peer_name: '客厅电脑',
          state: 'declined',
          reason: 'recipient_declined',
          updated_at_ms: 0,
        },
        {
          peer_id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          peer_name: '书房手机',
          state: 'cancelled',
          reason: 'cancelled',
          updated_at_ms: 0,
        },
      ],
    });
    renderPanel(item);
    expect(screen.queryByText(/接收方拒绝了文件/)).not.toBeInTheDocument();
    expect(screen.queryByText(/recipient_declined/)).not.toBeInTheDocument();
    expect(screen.queryByText(/cancelled/)).not.toBeInTheDocument();
    expect(screen.getAllByText('已拒收').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('已取消')).toBeInTheDocument();
  });

  it('labels a completed incoming file as received instead of delivered', () => {
    const item = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-00000000010c',
      direction: 'in',
      receive_state: 'received',
      delivery_state: undefined,
      name: '收到的文件.zip',
    });
    renderPanel(item);
    const summary = screen.getByTestId('content-detail-summary');
    expect(within(summary).getByText('接收')).toBeInTheDocument();
    expect(within(summary).getByText('已接收')).toBeInTheDocument();
    expect(screen.queryByText('已送达')).not.toBeInTheDocument();
  });

  it('shows 本机 as the outgoing file source and 文件 as its type, not the recipient list or mime', () => {
    const item = makeFileItem({
      direction: 'out',
      delivery_state: 'sending',
      name: '方案.pdf',
      mime: 'application/pdf',
    });
    renderPanel(item);
    const basicInfo = screen.getByRole('region', { name: '基础信息' });
    expect(within(basicInfo).getByText('来源')).toBeInTheDocument();
    expect(within(basicInfo).getByText('本机')).toBeInTheDocument();
    expect(within(basicInfo).getByText('类型')).toBeInTheDocument();
    expect(within(basicInfo).getByText('文件')).toBeInTheDocument();
    expect(within(basicInfo).queryByText('application/pdf')).not.toBeInTheDocument();
    expect(within(basicInfo).queryByText('发送给其他设备')).not.toBeInTheDocument();
  });

  it('leads with Basic info before Preview in the detail body', () => {
    renderPanel(
      makeFileItem({
        direction: 'in',
        receive_state: 'received',
        name: '截图.png',
        mime: 'image/png',
        local_path: '/Users/me/Downloads/截图.png',
      }),
    );
    const panel = screen.getByTestId('file-detail');
    const body = panel.querySelector('header')?.nextElementSibling;
    const basicInfo = screen.getByRole('region', { name: '基础信息' });
    expect(body?.firstElementChild).toBe(basicInfo);
    const preview = screen.getByRole('region', { name: '内容预览' });
    expect(basicInfo.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows outgoing upload progress only inside the active recipient row', () => {
    const active = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000103',
      direction: 'out',
      delivery_state: 'sending',
      name: '上传中.bin',
      size_bytes: 8_388_608,
      bytes_done: 2_097_152,
      targets: [
        {
          peer_id: 'dddccccccccccccccccccccccccccccc',
          peer_name: '书房手机',
          state: 'sending',
          updated_at_ms: 0,
          bytes_done: 2_097_152,
        },
      ],
    });
    renderPanel(active);
    expect(screen.queryByText(/已传输 2\.0 MB \/ 8\.0 MB/)).not.toBeInTheDocument();
    const bars = screen.getAllByRole('progressbar', { name: '文件传输进度' });
    expect(bars).toHaveLength(1);
    expect(bars[0]).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByText('书房手机')).toBeInTheDocument();
  });

  it('shows independent progress bars for two active recipients', () => {
    const active = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-00000000010d',
      direction: 'out',
      delivery_state: 'sending',
      name: '双设备.bin',
      size_bytes: 8_388_608,
      bytes_done: 5_242_880,
      targets: [
        {
          peer_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          peer_name: '客厅电脑',
          state: 'sending',
          updated_at_ms: 0,
          bytes_done: 1_048_576,
        },
        {
          peer_id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          peer_name: '书房手机',
          state: 'sending',
          updated_at_ms: 0,
          bytes_done: 4_194_304,
        },
      ],
    });
    renderPanel(active);
    const bars = screen.getAllByRole('progressbar', { name: '文件传输进度' });
    expect(bars.map((bar) => bar.getAttribute('aria-valuenow'))).toEqual(['12', '50']);
  });

  it('labels an in-flight incoming copy as receiving and shows real progress', () => {
    const active = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000106',
      direction: 'in',
      name: '手机视频.mp4',
      size_bytes: 92_087_859,
      bytes_done: 46_043_929,
      sender: 'abcdef0123456789abcdef0123456789',
      sender_name: 'vivo V2509A',
    });
    renderPanel(active);
    expect(screen.getByText('接收中')).toBeInTheDocument();
    expect(screen.queryByText('发送中')).not.toBeInTheDocument();
    expect(screen.getByText('正在接收文件，已接收的分块会实时反映在进度中。')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '文件传输进度' })).toHaveAttribute('aria-valuenow', '49');
    expect(screen.getByText(/已传输 43\.9 MB \/ 87\.8 MB/)).toBeInTheDocument();
  });

  it('marks an outgoing transfer as awaiting confirmation after its bytes are uploaded', () => {
    const active = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000104',
      direction: 'out',
      delivery_state: 'sending',
      name: '等待确认.bin',
      size_bytes: 8_388_608,
      bytes_done: 8_388_608,
    });
    renderPanel(active);
    expect(screen.getByText('等待确认')).toBeInTheDocument();
  });

  it('does not offer delete for an in-flight file but still allows pinning', () => {
    const active = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000105',
      delivery_state: 'sending',
      name: '进行中.bin',
    });
    const onTogglePin = vi.fn();
    renderPanel(active, { onTogglePin });
    expect(screen.getByRole('button', { name: '置顶 进行中.bin' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除记录 进行中.bin' })).not.toBeInTheDocument();
  });

  it('keeps header utility hover free of tooltip chrome', async () => {
    const user = userEvent.setup();
    renderPanel(makeFileItem({ name: '设计稿.zip', pinned: false }));
    const pin = screen.getByRole('button', { name: '置顶 设计稿.zip' });
    await user.hover(pin);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('pins and deletes a finished file item', async () => {
    const user = userEvent.setup();
    const received = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000101',
      direction: 'in',
      receive_state: 'received',
      name: '设计稿.zip',
    });
    const onTogglePin = vi.fn();
    const onDelete = vi.fn();
    renderPanel(received, { onTogglePin, onDelete });
    await user.click(screen.getByRole('button', { name: '置顶 设计稿.zip' }));
    expect(onTogglePin).toHaveBeenCalledWith(received);
    await user.click(screen.getByRole('button', { name: '删除记录 设计稿.zip' }));
    expect(onDelete).toHaveBeenCalledWith(received);
  });

  it('offers open, reveal and copy path in the bottom action bar', async () => {
    const user = userEvent.setup();
    const received = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000110',
      direction: 'in',
      receive_state: 'received',
      name: '设计稿.zip',
      local_path: '/Users/me/Downloads/设计稿.zip',
    });
    const onCopyPath = vi.fn();
    const onOpenFile = vi.fn();
    const onRevealFile = vi.fn();
    renderPanel(received, { onCopyPath, onOpenFile, onRevealFile });
    const rail = screen.getByTestId('content-detail-actions');
    await user.click(within(rail).getByRole('button', { name: '打开文件' }));
    await user.click(within(rail).getByRole('button', { name: '在文件夹中显示' }));
    await user.click(within(rail).getByRole('button', { name: '复制路径' }));
    const pathCard = screen.getByTestId('file-detail-saved-path');
    expect(within(pathCard).queryByRole('button')).not.toBeInTheDocument();
    expect(onCopyPath).toHaveBeenCalledWith(received);
    expect(onOpenFile).toHaveBeenCalledWith(received);
    expect(onRevealFile).toHaveBeenCalledWith(received);
  });

  it('only offers retry for a failed recipient and keeps delivered copies alone', async () => {
    const user = userEvent.setup();
    const failedTarget: DesktopFileTarget = {
      peer_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      peer_name: '客厅电脑',
      state: 'failed',
      reason: 'checksum_mismatch',
      retry_count: 2,
      updated_at_ms: 1_766_000_002_000,
      transfer_ids: ['019b3dc0-0000-7000-8000-000000000121', '019b3dc0-0000-7000-8000-000000000122'],
    };
    const item = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000120',
      direction: 'out',
      delivery_state: 'failed',
      delivery_reason: 'checksum_mismatch',
      targets: [
        failedTarget,
        {
          peer_id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          peer_name: '书房手机',
          state: 'delivered',
          updated_at_ms: 1_766_000_003_000,
        },
      ],
    });
    const onRetryTarget = vi.fn();
    renderPanel(item, { onRetryTarget });
    expect(screen.getByText('已送达 1/2 位收件人')).toBeInTheDocument();
    const failedRow = screen.getByTestId('file-detail-target-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    await user.click(within(failedRow).getByRole('button', { name: '重试发给 客厅电脑' }));
    expect(onRetryTarget).toHaveBeenCalledWith(item, failedTarget);
    const deliveredRow = screen.getByTestId('file-detail-target-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(within(deliveredRow).queryByRole('button', { name: /重试发给/ })).not.toBeInTheDocument();
    // Time column records the last change; a row without an action shows a dash.
    expect(within(failedRow).getByText(formatDateTime(1_766_000_002_000))).toBeInTheDocument();
    expect(within(deliveredRow).getByText(formatDateTime(1_766_000_003_000))).toBeInTheDocument();
    expect(within(deliveredRow).getByText('-')).toBeInTheDocument();
    expect(screen.getByText('时间')).toBeInTheDocument();
    expect(screen.getByText('操作')).toBeInTheDocument();
  });

  it('summarizes delivery with a per-recipient track and exact counts', () => {
    const item = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000124',
      direction: 'out',
      delivery_state: 'partial_delivered',
      targets: [
        { peer_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', peer_name: '客厅电脑', state: 'delivered', updated_at_ms: 0 },
        { peer_id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', peer_name: '书房手机', state: 'failed', updated_at_ms: 0 },
      ],
    });
    renderPanel(item);
    const track = screen.getByTestId('delivery-track');
    expect(track).toHaveAttribute('aria-label', '已送达 1/2 位收件人');
    expect(track.children).toHaveLength(2);
    expect(screen.getByText('已送达 1/2 位收件人')).toBeInTheDocument();
  });

  it('keeps the file name inside Content preview and says when preview is unavailable', () => {
    renderPanel(
      makeFileItem({
        direction: 'in',
        receive_state: 'received',
        name: '合同.pdf',
        mime: 'application/pdf',
        size_bytes: 2_097_152,
      }),
    );
    const preview = screen.getByRole('region', { name: '内容预览' });
    expect(within(preview).getByText('合同.pdf')).toBeInTheDocument();
    expect(within(preview).getByText(/application\/pdf/)).toBeInTheDocument();
    expect(within(preview).getByText('无法预览')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '合同.pdf' })).toBeInTheDocument();
  });

  it('shows an image preview and hides it when loading fails', async () => {
    const item = makeFileItem({
      transfer_id: '019b3dc0-0000-7000-8000-000000000123',
      direction: 'in',
      receive_state: 'received',
      name: '截图.png',
      mime: 'image/png',
      local_path: '/Users/me/Downloads/截图.png',
    });
    renderPanel(item, { preview: 'data:image/png;base64,AAAA' });
    const image = await screen.findByRole('img', { name: '文件预览' });
    expect(image).toHaveAttribute('src', 'data:image/png;base64,AAAA');
    fireEvent.error(image);
    expect(screen.queryByRole('img', { name: '文件预览' })).not.toBeInTheDocument();
  });
});
