import { render, screen, within } from '@testing-library/react';
import { Card } from '@/components/card';

describe('Card', () => {
  it('renders an Ant-style header with a title, extra actions and a divider', () => {
    const { container } = render(
      <Card title="设备列表" description="2 台设备" extra={<button type="button">重新扫描</button>}>
        <p>列表内容</p>
      </Card>,
    );

    const card = container.querySelector('section');
    expect(card).not.toBeNull();
    expect(within(card!).getByRole('heading', { name: '设备列表' })).toBeInTheDocument();
    expect(within(card!).getByText('2 台设备')).toBeInTheDocument();
    expect(within(card!).getByRole('button', { name: '重新扫描' })).toBeInTheDocument();

    expect(card!.querySelector('[data-card-divider="header"]')).toBeNull();
    expect(within(card!).getByRole('banner')).toHaveClass('border-b');
    expect(within(card!).getByText('列表内容')).toBeInTheDocument();
  });

  it('renders no header without title, description or extra', () => {
    const { container } = render(<Card>仅内容</Card>);
    expect(container.querySelector('header')).toBeNull();
    expect(screen.getByText('仅内容')).toBeInTheDocument();
  });

  it('supports a section eyebrow above the title', () => {
    render(
      <Card eyebrow="THIS DEVICE" title="书房电脑">
        内容
      </Card>,
    );
    expect(screen.getByText('THIS DEVICE')).toHaveClass('uppercase');
    expect(screen.getByRole('heading', { name: '书房电脑' })).toBeInTheDocument();
  });

  it('supports footer and equal-width actions below the body', () => {
    const { container } = render(
      <Card
        title="文件"
        footer="上次更新 2 分钟前"
        actions={[
          <button key="edit" type="button">
            编辑
          </button>,
          <button key="delete" type="button">
            删除
          </button>,
        ]}
      >
        文件内容
      </Card>,
    );

    expect(screen.getByText('上次更新 2 分钟前')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除' })).toBeInTheDocument();
    expect(container.querySelectorAll('[role="group"] > div')).toHaveLength(2);
  });

  it('supports a borderless variant and small size', () => {
    const { container } = render(
      <Card variant="borderless" size="small" title="紧凑卡片">
        内容
      </Card>,
    );
    const card = container.querySelector('section');
    expect(card).toHaveClass('border-transparent');
    expect(card).not.toHaveClass('border-line');
    expect(within(card!).getByRole('heading', { name: '紧凑卡片' })).toHaveClass('text-subheading');
  });
});
