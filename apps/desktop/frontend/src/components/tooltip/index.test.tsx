import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Tooltip } from '@/components/tooltip';

describe('Tooltip', () => {
  it('opens after hover, links the trigger with aria-describedby and closes on leave', async () => {
    render(
      <Tooltip title="帮助说明" mouseEnterDelay={0} mouseLeaveDelay={0}>
        <button type="button">触发</button>
      </Tooltip>,
    );
    const trigger = screen.getByRole('button', { name: '触发' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    fireEvent.mouseEnter(trigger);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('帮助说明');
    expect(screen.getByTestId('tooltip-arrow')).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-describedby', tooltip.id);

    fireEvent.mouseLeave(trigger);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('opens on focus and closes on Escape', async () => {
    render(
      <Tooltip title="快捷键提示" mouseEnterDelay={0}>
        <button type="button">聚焦我</button>
      </Tooltip>,
    );
    const trigger = screen.getByRole('button', { name: '聚焦我' });
    fireEvent.focus(trigger);
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});
