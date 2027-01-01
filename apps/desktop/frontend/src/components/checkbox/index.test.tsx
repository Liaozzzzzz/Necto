import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Checkbox } from '@/components/checkbox';

describe('Checkbox', () => {
  it('toggles through the native checkbox and keeps the accessible name', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Checkbox onChange={onChange}>排除敏感条目</Checkbox>);
    const checkbox = screen.getByRole('checkbox', { name: '排除敏感条目' });
    await user.click(checkbox);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(checkbox).toBeChecked();
  });

  it('keeps the Ant 16px box with a 4px corner radius', () => {
    const { container } = render(<Checkbox>排除敏感条目</Checkbox>);
    const box = container.querySelector('label > span');
    expect(box).toHaveClass('size-4', 'rounded-[4px]', 'border-line-strong', 'bg-paper-raised');
  });

  it('supports the indeterminate state', () => {
    render(<Checkbox indeterminate>部分选择</Checkbox>);
    const checkbox = screen.getByRole('checkbox', { name: '部分选择' }) as HTMLInputElement;
    expect(checkbox.indeterminate).toBe(true);
  });

  it('does not toggle when disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Checkbox disabled onChange={onChange}>
        禁用
      </Checkbox>,
    );
    await user.click(screen.getByRole('checkbox', { name: '禁用' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
