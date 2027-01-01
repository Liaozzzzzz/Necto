import { render, screen } from '@testing-library/react';
import { Empty } from '@/components/empty';

describe('Empty', () => {
  it('renders a default illustration, title, description and action', () => {
    const { container } = render(
      <Empty title="还没有内容" description="复制文本或发送文件后会显示在这里。">
        <button type="button">刷新</button>
      </Empty>,
    );

    expect(screen.getByText('还没有内容')).toBeInTheDocument();
    expect(screen.getByText('复制文本或发送文件后会显示在这里。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刷新' })).toBeInTheDocument();
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('accepts a custom image and lets the caller hide it', () => {
    const { container, rerender } = render(
      <Empty image={<span data-testid="custom-image">图</span>} imageStyle={{ width: 64 }} title="空" />,
    );
    expect(screen.getByTestId('custom-image')).toBeInTheDocument();
    expect(screen.getByTestId('custom-image').parentElement).toHaveStyle({ width: '64px' });

    rerender(<Empty image={false} title="空" />);
    expect(container.querySelector('svg')).toBeNull();
  });
});
