import type { DashboardData, PageKey } from "../lib/types";
import { formatDateTime, formatRelativeTime, platformLabel, shortId } from "../lib/format";
import { cn } from "../lib/cn";
import { PageHeader, PanelHeading, EmptyState, StatusBadge } from "../components/Ui";
import { buttonQuiet, buttonSmall, panel } from "../components/uiStyles";
import { Icon } from "../components/Icon";

interface DevicesPageProps {
  data: DashboardData;
  onNavigate: (page: PageKey) => void;
}

function deviceTone(device: DashboardData["devices"][number]): "success" | "danger" | "neutral" {
  if (device.state !== 0) return "danger";
  return device.online ? "success" : "neutral";
}

function deviceState(device: DashboardData["devices"][number]): string {
  if (device.state !== 0) return "已移除";
  return device.online ? "在线" : "离线";
}

const capabilityNames: Array<[number, string]> = [
  [1 << 0, "文本"],
  [1 << 1, "网页内容"],
  [1 << 2, "图片"],
  [1 << 3, "文件"],
  [1 << 4, "中继"],
  [1 << 5, "清单"],
  [1 << 6, "按需文件"],
  [1 << 7, "通知"],
  [1 << 8, "置顶"],
  [1 << 9, "文件夹同步"],
  [1 << 10, "压缩"],
];

function capabilityLabel(capabilities: number): string {
  const labels = capabilityNames
    .filter(([bit]) => (capabilities & bit) !== 0)
    .map(([, label]) => label);
  return labels.length > 0 ? labels.join("、") : "—";
}

const tableHead =
  "border-b border-line px-3 pb-2.5 text-left font-mono text-[9px] font-semibold uppercase tracking-[0.1em] whitespace-nowrap text-muted";
const tableCell = "border-b border-line/65 px-3 py-3.5 align-middle text-ink-soft";
const summaryLabel = "whitespace-nowrap text-[10px] text-muted";
const summaryValue =
  "font-display text-[25px] font-semibold leading-[1.2] tracking-[-0.02em] tabular-nums max-[560px]:text-[22px]";

export function DevicesPage({ data, onNavigate }: DevicesPageProps) {
  const { devices, status } = data;
  const now = status.now_ms;
  const counts = status.devices;

  return (
    <>
      <PageHeader
        eyebrow="DEVICES · 设备"
        title="设备"
        description="这里列出已加入服务器设备网络的设备。在线状态根据当前连接实时更新；在此移除成员只会撤销服务器访问，不会解除设备之间已有的局域网直连。"
      />

      <section
        className="mb-5 flex overflow-x-auto rounded-2xl border border-line bg-paper-raised shadow-[0_8px_26px_rgb(23_37_31/0.04)]"
        aria-label="设备摘要"
      >
        <div className="flex min-w-[120px] flex-1 flex-col gap-0.5 border-r border-line px-5 py-[15px] last:border-r-0 max-[560px]:min-w-[104px] max-[560px]:px-[15px] max-[560px]:py-[13px]">
          <span className={summaryLabel}>活跃成员</span>
          <strong className={summaryValue}>{counts.active}</strong>
        </div>
        <div className="flex min-w-[120px] flex-1 flex-col gap-0.5 border-r border-line px-5 py-[15px] last:border-r-0 max-[560px]:min-w-[104px] max-[560px]:px-[15px] max-[560px]:py-[13px]">
          <span className={summaryLabel}>当前在线</span>
          <strong className={summaryValue}>{counts.online}</strong>
        </div>
        <div className="flex min-w-[120px] flex-1 flex-col gap-0.5 border-r border-line px-5 py-[15px] last:border-r-0 max-[560px]:min-w-[104px] max-[560px]:px-[15px] max-[560px]:py-[13px]">
          <span className={summaryLabel}>浏览器成员</span>
          <strong className={summaryValue}>{counts.web}</strong>
        </div>
        <div className="flex min-w-[120px] flex-1 flex-col gap-0.5 border-r border-line px-5 py-[15px] last:border-r-0 max-[560px]:min-w-[104px] max-[560px]:px-[15px] max-[560px]:py-[13px]">
          <span className={summaryLabel}>已移除</span>
          <strong className={summaryValue}>{counts.revoked}</strong>
        </div>
      </section>

      <section className={panel} aria-labelledby="devices-table-title">
        <PanelHeading
          title="设备与在线状态"
          description={`共 ${counts.total} 台设备`}
          action={
            <button
              type="button"
              className={cn(buttonQuiet, buttonSmall)}
              onClick={() => onNavigate("send")}
            >
              <Icon name="lock" size={15} /> 配对浏览器成员
            </button>
          }
        />
        {devices.length === 0 ? (
          <EmptyState
            icon="devices"
            title="还没有设备加入设备网络"
            description="在可信设备上完成配对后，新设备会出现在这里。服务器不会预置设备或密钥。"
            action={
              <button
                type="button"
                className={buttonQuiet}
                onClick={() => onNavigate("send")}
              >
                查看配对步骤 <Icon name="arrowRight" size={16} />
              </button>
            }
          />
        ) : (
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-xs">
              <caption className="sr-only">设备网络成员列表</caption>
              <thead>
                <tr>
                  <th scope="col" className={tableHead}>设备</th>
                  <th scope="col" className={tableHead}>平台</th>
                  <th scope="col" className={tableHead}>状态</th>
                  <th scope="col" className={tableHead}>最近在线</th>
                  <th scope="col" className={tableHead}>加入时间</th>
                  <th scope="col" className={tableHead}>支持功能</th>
                </tr>
              </thead>
              <tbody className="[&>tr:last-child>td]:border-b-0">
                {devices.map((device) => (
                  <tr key={device.device_id} className="transition-colors hover:bg-paper/55">
                    <td className={tableCell}>
                      <div className="flex items-center gap-2.5">
                        <span
                          className="inline-grid size-[34px] flex-none place-items-center rounded-[10px] bg-pine-100 font-display text-base font-bold text-pine-700"
                          aria-hidden="true"
                        >
                          {device.name.trim().slice(0, 1).toUpperCase() || "N"}
                        </span>
                        <div>
                          <strong className="block text-xs font-semibold leading-[1.35]">
                            {device.name || "未命名设备"}
                          </strong>
                          <code
                            className="mt-0.5 block text-[10px] leading-[1.5] text-muted"
                            title={device.device_id}
                          >
                            {shortId(device.device_id, 16)}
                          </code>
                        </div>
                      </div>
                    </td>
                    <td className={tableCell}>{platformLabel(device.platform)}</td>
                    <td className={tableCell}>
                      <StatusBadge tone={deviceTone(device)}>{deviceState(device)}</StatusBadge>
                    </td>
                    <td className={tableCell}>
                      {device.online ? (
                        <span className="text-moss">在线</span>
                      ) : (
                        <span title={formatDateTime(device.last_seen_ms)}>
                          {formatRelativeTime(device.last_seen_ms, now)}
                        </span>
                      )}
                    </td>
                    <td className={tableCell}>{formatDateTime(device.joined_at_ms)}</td>
                    <td className={tableCell}>
                      <span className="block max-w-[220px] text-[10.5px] leading-[1.5] text-muted">
                        {capabilityLabel(device.capabilities)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
