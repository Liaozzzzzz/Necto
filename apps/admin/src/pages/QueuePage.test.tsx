import type { QueueItem } from "@necto/web-shared";
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { DashboardData } from "../lib/types";
import { QueuePage } from "./QueuePage";

function makeItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    envelope_id: 1,
    msg_id: "aa".repeat(16),
    sender: "bb".repeat(16),
    sender_name: "Alice 的 MacBook",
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
      version: "test",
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

describe("QueuePage", () => {
  it("shows delivered progress and a terminal status once every recipient acked transport delivery", () => {
    render(<QueuePage data={makeData([makeItem({ queued: 0, delivered: 2 })])} />);
    expect(screen.getByText("2 / 2 已送达")).toBeInTheDocument();
    expect(screen.getByText("全部送达")).toBeInTheDocument();
    expect(screen.getByText("Alice 的 MacBook")).toBeInTheDocument();
    expect(screen.queryByText("活跃")).not.toBeInTheDocument();
    expect(screen.queryByText("0 / 2 已确认")).not.toBeInTheDocument();
  });

  it("distinguishes waiting, in-flight and expired envelopes", () => {
    render(
      <QueuePage
        data={makeData([
          makeItem({ envelope_id: 1, queued: 2 }),
          makeItem({ envelope_id: 2, queued: 1, delivered: 1 }),
          makeItem({
            envelope_id: 3, state: 1, recipient_count: 0, queued: 0, delivered: 0,
          }),
        ])}
      />,
    );
    const table = screen.getByRole("table");
    expect(within(table).getByText("等待投递")).toBeInTheDocument();
    expect(within(table).getByText("投递中")).toBeInTheDocument();
    expect(within(table).getByText("1 / 2 已送达")).toBeInTheDocument();
    expect(within(table).getByText("已过期")).toBeInTheDocument();
  });

  it("still treats application-level acks as confirmation", () => {
    render(
      <QueuePage
        data={makeData([
          makeItem({ state: 2, queued: 0, delivered: 0, acked: 2 }),
        ])}
      />,
    );
    expect(screen.getByText("全部确认")).toBeInTheDocument();
    expect(screen.getByText("2 / 2 已送达")).toBeInTheDocument();
  });

  it("falls back to a placeholder when the sender has no member name", () => {
    render(<QueuePage data={makeData([makeItem({ sender_name: "" })])} />);
    expect(screen.getByText("未命名设备")).toBeInTheDocument();
    expect(screen.getByTitle("bb".repeat(16))).toHaveTextContent("设备 bbbbbbbbbb…");
  });
});
