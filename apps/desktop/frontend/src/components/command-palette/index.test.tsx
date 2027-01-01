import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CommandPalette, type PaletteCommand } from '@/components/command-palette';

function makeCommands(): PaletteCommand[] {
  return [
    {
      id: 'nav-overview',
      group: '页面',
      label: '总览',
      hint: '今日与最近收录',
      icon: 'overview',
      keywords: 'overview',
      run: vi.fn(),
    },
    {
      id: 'nav-settings',
      group: '页面',
      label: '设置',
      hint: '监听、启动与保存偏好',
      icon: 'settings',
      keywords: 'settings',
      run: vi.fn(),
    },
    {
      id: 'theme-pine',
      group: '外观',
      label: '切换主题 · 晨光',
      icon: 'palette',
      keywords: 'theme',
      run: vi.fn(),
    },
  ];
}

describe('CommandPalette', () => {
  it('renders nothing while closed', () => {
    const { container } = render(<CommandPalette open={false} commands={makeCommands()} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('filters by label, hint and keywords, then runs the command with Enter', async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    const onClose = vi.fn();
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: '命令面板' });
    const input = screen.getByRole('combobox', { name: '搜索页面、动作或外观设置…' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(3);

    await user.type(input, '主题');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /切换主题 · 晨光/ })).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Enter}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(commands[2].run).toHaveBeenCalledTimes(1);
    expect(commands[0].run).not.toHaveBeenCalled();
  });

  it('moves the selection with the arrow keys and wraps around', async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    const onClose = vi.fn();
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    const input = screen.getByRole('combobox');
    await user.click(input);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(commands[1].run).toHaveBeenCalledTimes(1);

    await user.keyboard('{ArrowUp}{ArrowUp}{Enter}');
    expect(commands[2].run).toHaveBeenCalledTimes(1);
  });

  it('supports keyword search, shows an empty state, and closes with Escape', async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    const onClose = vi.fn();
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    const input = screen.getByRole('combobox');
    await user.type(input, 'settings');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /设置/ })).toBeInTheDocument();

    await user.clear(input);
    await user.type(input, 'zzz-no-match');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('没有匹配的命令')).toBeInTheDocument();

    await user.keyboard('{Enter}');
    expect(commands.every((command) => !vi.isMockFunction(command.run) || command.run.mock.calls.length === 0)).toBe(
      true,
    );

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('runs a command when its row is clicked', async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    const onClose = vi.fn();
    render(<CommandPalette open commands={commands} onClose={onClose} />);

    await user.click(screen.getByRole('option', { name: /总览/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(commands[0].run).toHaveBeenCalledTimes(1);
  });
});
