import { render, screen } from '@testing-library/react';
import { Divider } from '@/components/divider';

describe('Divider', () => {
  it('renders a horizontal separator with optional centered text', () => {
    render(<Divider>或者</Divider>);
    const divider = screen.getByRole('separator');
    expect(divider).toHaveTextContent('或者');
    expect(divider).toHaveAttribute('aria-orientation', 'horizontal');
    expect(divider).toHaveClass('my-6');
  });

  it('supports dashed, vertical and orientation variants', () => {
    const { rerender } = render(<Divider dashed />);
    expect(screen.getByRole('separator')).toHaveClass('border-dashed');

    rerender(<Divider type="vertical" />);
    expect(screen.getByRole('separator')).toHaveAttribute('aria-orientation', 'vertical');

    rerender(<Divider orientation="left">分组</Divider>);
    expect(screen.getByRole('separator')).toHaveTextContent('分组');

    rerender(<Divider spacing="none" />);
    expect(screen.getByRole('separator')).not.toHaveClass('my-6');
  });
});
