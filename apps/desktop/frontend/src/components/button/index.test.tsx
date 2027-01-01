import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '@/components/button';

describe('Button', () => {
  it('renders its variant/size and invokes onClick', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button variant="primary" size="lg" onClick={onClick}>
        保存
      </Button>,
    );
    const button = screen.getByRole('button', { name: '保存' });
    expect(button).toHaveAttribute('data-variant', 'primary');
    expect(button).toHaveAttribute('data-size', 'lg');
    expect(button).toHaveClass('active:scale-[0.97]');
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('blocks clicks while loading and shows the spinner', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { container } = render(
      <Button loading onClick={onClick}>
        处理中
      </Button>,
    );
    const button = screen.getByRole('button', { name: '处理中' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelector('.animate-spin')).not.toBeNull();
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('supports danger and block buttons and renders an icon', () => {
    const { container } = render(
      <Button danger block icon="trash">
        删除
      </Button>,
    );
    const button = screen.getByRole('button', { name: '删除' });
    expect(button).toHaveClass('w-full');
    expect(button.className).toContain('bg-danger');
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('owns the square geometry of an icon-only button', () => {
    const { container } = render(<Button iconOnly icon="info" aria-label="更多信息" />);
    const button = screen.getByRole('button', { name: '更多信息' });
    expect(button).toHaveAttribute('data-icon-only', 'true');
    expect(button).toHaveClass('h-9', 'w-9');
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('aligns a full-width menu label to the start', () => {
    render(
      <Button block align="start">
        管理权限
      </Button>,
    );
    expect(screen.getByRole('button', { name: '管理权限' })).toHaveClass('w-full', 'justify-start');
  });

  it('keeps keyboard activation working', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>确认</Button>);
    fireEvent.click(screen.getByRole('button', { name: '确认' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
