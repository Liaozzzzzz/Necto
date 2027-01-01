import { render, screen } from '@testing-library/react';
import { Tag } from '@/components/tag';

describe('Tag', () => {
  it('owns the shared pill geometry and semantic tone', () => {
    render(<Tag tone="success">在线</Tag>);
    const tag = screen.getByText('在线');
    expect(tag).toHaveClass('rounded-full', 'bg-moss-soft', 'text-moss');
  });

  it('supports a status dot and an outlined tone', () => {
    const { container } = render(
      <Tag tone="gold" variant="outlined" dot>
        未配对
      </Tag>,
    );
    expect(screen.getByText('未配对')).toHaveClass('border', 'bg-transparent');
    expect(container.querySelector('[aria-hidden="true"]')).toHaveClass('bg-current');
  });

  it('supports a fixed-size circle for numeric counters', () => {
    render(
      <Tag size="small" shape="circle">
        12
      </Tag>,
    );
    expect(screen.getByText('12')).toHaveClass('size-5', 'p-0');
  });
});
