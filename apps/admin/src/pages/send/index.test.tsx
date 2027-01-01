import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { encodePairWrap, generateIdentity, sealPairWrap, type KeyEntry, type PairingJoinResult } from '@necto/core-ts';
import { SendPage } from '@/pages/send';
import { clearMemberState, memberStateFromPairing, saveMemberState } from '@/lib/member';
import { connectStoredMember, persistMemberSequence, unlockWithPairingUri } from '@/lib/memberAccess';

vi.mock('@/lib/memberAccess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/memberAccess')>();
  return {
    ...actual,
    connectStoredMember: vi.fn(),
    persistMemberSequence: vi.fn(),
    unlockWithPairingUri: vi.fn(),
  };
});

function pairedState() {
  const identity = generateIdentity();
  const inviter = generateIdentity();
  const groupId = new Uint8Array(16).fill(4);
  const entries: KeyEntry[] = [{ epoch: 1, key: new Uint8Array(32).fill(5) }];
  const wrap = sealPairWrap({
    groupId,
    cDeviceId: identity.deviceId,
    tDeviceId: inviter.deviceId,
    cXPub: identity.x25519Public,
    tXPriv: inviter.x25519Private,
    epoch: 1,
    entries,
    issuedAtMs: 1_766_000_000_000,
    nonce: new Uint8Array(24),
  });
  const join = {
    uri: {} as PairingJoinResult['uri'],
    inviterDeviceId: inviter.deviceId,
    groupId,
    keyEpoch: 1,
    keys: entries,
    wrapC: encodePairWrap(wrap),
    peerX25519Public: inviter.x25519Public,
    issuedAtMs: 1_766_000_000_000,
    transcript: new Uint8Array(32),
    sas: '000000',
    hub: {
      url: 'ws://nas.example/ws/v1',
      deviceId: new Uint8Array(16).fill(2),
      ed25519Public: new Uint8Array(32).fill(3),
      capabilities: 15,
      sessionId: new Uint8Array(16),
      keyEpoch: 1,
    },
  } as PairingJoinResult;
  return memberStateFromPairing(identity, join, 1);
}

afterEach(async () => {
  await clearMemberState();
});

describe('SendPage', () => {
  it('stays locked without a browser member and offers the pairing URI form', async () => {
    render(<SendPage />);
    expect(await screen.findByLabelText('配对码')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /配对并连接/ })).toBeDisabled();
    expect(screen.queryByLabelText('文本内容')).not.toBeInTheDocument();
  });

  it('restores a saved member, shows the composer, and sends a ClipPut', async () => {
    const state = pairedState();
    await saveMemberState(state);
    const sendClipPut = vi.fn(async (text: string) => ({
      msgId: new Uint8Array(16).fill(9),
      eventId: new Uint8Array(16).fill(8),
      seq: 1,
      epoch: 1,
      contentId: new Uint8Array(32).fill(7),
      text,
    }));
    const fakeSession = {
      currentEpoch: () => 1,
      nextSequence: 2,
      sendClipPut,
      close: vi.fn(),
    };
    vi.mocked(connectStoredMember).mockResolvedValue(fakeSession as never);
    vi.mocked(persistMemberSequence).mockResolvedValue({ ...state, nextSeq: 2 });

    const user = userEvent.setup();
    render(<SendPage />);
    const textarea = await screen.findByLabelText('文本内容');
    await vi.waitFor(() => expect(textarea).toBeEnabled());
    expect(screen.queryByRole('checkbox', { name: /接收成员/ })).not.toBeInTheDocument();
    await user.type(textarea, 'hello from admin');
    await user.click(screen.getByRole('button', { name: /^发送$/ }));
    await vi.waitFor(() => expect(sendClipPut).toHaveBeenCalledWith('hello from admin'));
    expect(await screen.findByRole('status')).toHaveTextContent('已发送给全部可用设备。');
    expect(textarea).toHaveValue('');
  });

  it('uploads a selected file through MemberSession.sendFileStream', async () => {
    const state = pairedState();
    await saveMemberState(state);
    const sendFileStream = vi.fn(
      async (
        source: AsyncIterable<Uint8Array>,
        size: number,
        name: string,
        options?: { mime?: string; onProgress?: (done: number, total: number | null) => void },
      ) => {
        const parts: Uint8Array[] = [];
        for await (const part of source) parts.push(part);
        const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let offset = 0;
        for (const part of parts) {
          bytes.set(part, offset);
          offset += part.length;
        }
        options?.onProgress?.(1, 1);
        return {
          msgId: new Uint8Array(16).fill(1),
          transferId: new Uint8Array(16).fill(2),
          name,
          size: bytes.length,
          chunkCount: 1,
          manifestDigest: new Uint8Array(32).fill(3),
          blobId: new Uint8Array(32).fill(4),
          epoch: 1,
          bytes,
          receivedSize: size,
        };
      },
    );
    const fakeSession = { currentEpoch: () => 1, nextSequence: 2, sendFileStream, close: vi.fn() };
    vi.mocked(connectStoredMember).mockResolvedValue(fakeSession as never);

    const user = userEvent.setup();
    render(<SendPage />);
    const input = await screen.findByLabelText('选择文件');
    await vi.waitFor(() => expect(input).toBeEnabled());
    const uploaded = new File([new Uint8Array([1, 2, 3, 4])], 'notes.bin', { type: 'application/octet-stream' });
    await user.upload(input, uploaded);
    expect(await screen.findByText(/notes.bin · 4 字节/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /发送文件/ }));
    await vi.waitFor(() => expect(sendFileStream).toHaveBeenCalledOnce());
    const [, size, name, options] = sendFileStream.mock.calls[0] as unknown as [
      unknown,
      number,
      string,
      { mime?: string },
    ];
    const streamed = await (sendFileStream.mock.results[0].value as Promise<{
      bytes: Uint8Array;
      receivedSize: number;
    }>);
    expect(streamed.receivedSize).toBe(4);
    expect(Array.from(streamed.bytes)).toEqual([1, 2, 3, 4]);
    expect(size).toBe(4);
    expect(name).toBe('notes.bin');
    expect(options.mime).toBe('application/octet-stream');
    expect(await screen.findByRole('status')).toHaveTextContent('文件已发送：notes.bin');
  });
  it('shows the inviter name in the custom pairing SAS dialog', async () => {
    let answer: boolean | undefined;
    vi.mocked(unlockWithPairingUri).mockImplementation(async (_uri, options) => {
      answer = await options?.confirmSAS?.('123456', {
        deviceId: new Uint8Array(16),
        name: '书房电脑',
      });
      throw new Error('test stops after the SAS answer');
    });
    const user = userEvent.setup();
    render(<SendPage />);
    await user.type(await screen.findByLabelText('配对码'), 'necto://pair?v=1&group=abc');
    await user.click(screen.getByRole('button', { name: /配对并连接/ }));

    const dialog = await screen.findByRole('dialog', { name: '核对另一台设备上的验证码' });
    expect(within(dialog).getByText(/加入「书房电脑」的设备网络/)).toBeInTheDocument();
    expect(within(dialog).getByText('123456')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '确认一致' }));
    await vi.waitFor(() => expect(answer).toBe(true));
  });
});
