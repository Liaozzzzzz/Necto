import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LoginPage } from '@/pages/login';

function response(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('LoginPage', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    sessionStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requires both fields before making a request', async () => {
    const user = userEvent.setup();
    render(<LoginPage onAuthenticated={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /进入管理台/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('请输入用户名和密码。');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the generic error for invalid credentials', async () => {
    fetchMock.mockResolvedValueOnce(
      response(
        {
          error: { code: 'invalid_credentials', message: 'Invalid username or password.' },
        },
        401,
      ),
    );
    const user = userEvent.setup();
    const onAuthenticated = vi.fn();
    render(<LoginPage onAuthenticated={onAuthenticated} />);
    await user.type(screen.getByLabelText('用户名'), 'admin');
    await user.type(screen.getByLabelText('密码'), 'wrong password');
    await user.click(screen.getByRole('button', { name: /进入管理台/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('用户名或密码不正确。');
    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it('reports success and stores the session only in sessionStorage', async () => {
    fetchMock.mockResolvedValueOnce(
      response(
        {
          token: 's'.repeat(43),
          username: 'admin',
          expires_at_ms: Date.now() + 60_000,
        },
        200,
      ),
    );
    const user = userEvent.setup();
    const onAuthenticated = vi.fn();
    render(<LoginPage onAuthenticated={onAuthenticated} />);
    await user.type(screen.getByLabelText('用户名'), 'admin');
    await user.type(screen.getByLabelText('密码'), 'testing password 123');
    await user.click(screen.getByRole('button', { name: /进入管理台/ }));
    await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem('necto.admin.session.v1')).toContain('s'.repeat(43));
    expect(localStorage.length).toBe(0);
  });

  it('explains that login unlocks only the read-only panel', () => {
    render(<LoginPage onAuthenticated={vi.fn()} notice="会话已过期，请重新登录。" />);
    expect(screen.getByRole('status')).toHaveTextContent('会话已过期');
    expect(screen.getByText('登录后可查看管理数据。')).toBeInTheDocument();
  });
});
