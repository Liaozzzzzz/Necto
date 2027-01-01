import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AuditPage } from '@/pages/audit';
import type { DashboardData } from '@/lib/types';

function makeData(): DashboardData {
  return {
    audit: [
      {
        id: 2,
        ts_ms: 1_766_000_002_000,
        actor: 'admin',
        action: 'web.file_offer',
        target: 'device',
        result: 'ok',
        detail: 'Web 成员发送文件',
      },
      {
        id: 1,
        ts_ms: 1_766_000_001_000,
        actor: 'admin',
        action: 'admin.login.ok',
        target: 'admin',
        result: 'ok',
        detail: '管理员登录',
      },
    ],
  } as DashboardData;
}

describe('AuditPage', () => {
  it('filters activity through the Tailwind Listbox', async () => {
    const user = userEvent.setup();
    render(<AuditPage data={makeData()} />);
    expect(screen.getByText('浏览器发送文件')).toBeInTheDocument();
    expect(screen.getByText('管理员登录成功')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '按操作类型筛选' }));
    await user.click(await screen.findByRole('option', { name: '管理员登录与退出' }));

    expect(screen.getByText('管理员登录成功')).toBeInTheDocument();
    expect(screen.queryByText('浏览器发送文件')).not.toBeInTheDocument();
    expect(screen.getByText('当前显示 1 条，已加载最近 2 条')).toBeInTheDocument();
  });
});
