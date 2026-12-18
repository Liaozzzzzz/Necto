import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  encodePairWrap, generateIdentity, sealPairWrap, type KeyEntry, type PairingJoinResult,
} from "@necto/core-ts";
import { SendPage } from "./SendPage";
import { clearMemberState, memberStateFromPairing, saveMemberState } from "../lib/member";
import { connectStoredMember, persistMemberSequence } from "../lib/memberAccess";

vi.mock("../lib/memberAccess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/memberAccess")>();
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
  const knotId = new Uint8Array(16).fill(4);
  const entries: KeyEntry[] = [{ epoch: 1, key: new Uint8Array(32).fill(5) }];
  const wrap = sealPairWrap({
    knotId, cDeviceId: identity.deviceId, tDeviceId: inviter.deviceId,
    cXPub: identity.x25519Public, tXPriv: inviter.x25519Private, epoch: 1, entries,
    issuedAtMs: 1_766_000_000_000, nonce: new Uint8Array(24),
  });
  const join = {
    uri: {} as PairingJoinResult["uri"], inviterDeviceId: inviter.deviceId, knotId, keyEpoch: 1,
    keys: entries, wrapC: encodePairWrap(wrap), peerX25519Public: inviter.x25519Public,
    issuedAtMs: 1_766_000_000_000, transcript: new Uint8Array(32), sas: "000000",
    hub: { url: "ws://nas.example/ws/v1", deviceId: new Uint8Array(16).fill(2), ed25519Public: new Uint8Array(32).fill(3), capabilities: 15, sessionId: new Uint8Array(16), keyEpoch: 1 },
  } as PairingJoinResult;
  return memberStateFromPairing(identity, join, 1);
}

afterEach(async () => { await clearMemberState(); });

describe("SendPage", () => {
  it("stays locked without a browser member and offers the pairing URI form", async () => {
    render(<SendPage />);
    expect(await screen.findByLabelText("配对 URI")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /配对并解锁/ })).toBeDisabled();
    expect(screen.queryByLabelText("文本内容")).not.toBeInTheDocument();
  });

  it("restores a saved member, shows the composer, and sends a ClipPut", async () => {
    const state = pairedState();
    await saveMemberState(state);
    const sendClipPut = vi.fn(async (text: string) => ({
      msgId: new Uint8Array(16).fill(9), eventId: new Uint8Array(16).fill(8),
      seq: 1, epoch: 1, contentId: new Uint8Array(32).fill(7), text,
    }));
    const fakeSession = {
      currentEpoch: () => 1, nextSequence: 2, sendClipPut,
      close: vi.fn(),
    };
    vi.mocked(connectStoredMember).mockResolvedValue(fakeSession as never);
    vi.mocked(persistMemberSequence).mockResolvedValue({ ...state, nextSeq: 2 });

    const user = userEvent.setup();
    render(<SendPage />);
    const textarea = await screen.findByLabelText("文本内容");
    await vi.waitFor(() => expect(textarea).toBeEnabled());
    await user.type(textarea, "hello from admin");
    await user.click(screen.getByRole("button", { name: /^发送$/ }));
    await vi.waitFor(() => expect(sendClipPut).toHaveBeenCalledWith("hello from admin"));
    expect(await screen.findByRole("status")).toHaveTextContent("已发送到全部设备");
    expect(textarea).toHaveValue("");
  });


  it("uploads a selected file through MemberSession.sendFile", async () => {
    const state = pairedState();
    await saveMemberState(state);
    const sendFile = vi.fn(async (data: Uint8Array, name: string, options?: { mime?: string; onProgress?: (done: number, total: number) => void }) => {
      options?.onProgress?.(1, 1);
      return {
        msgId: new Uint8Array(16).fill(1), transferId: new Uint8Array(16).fill(2), name,
        size: data.length, chunkCount: 1, manifestDigest: new Uint8Array(32).fill(3),
        blobId: new Uint8Array(32).fill(4), epoch: 1,
      };
    });
    const fakeSession = { currentEpoch: () => 1, nextSequence: 2, sendFile, close: vi.fn() };
    vi.mocked(connectStoredMember).mockResolvedValue(fakeSession as never);

    const user = userEvent.setup();
    render(<SendPage />);
    const input = await screen.findByLabelText("选择文件");
    await vi.waitFor(() => expect(input).toBeEnabled());
    const uploaded = new File([new Uint8Array([1, 2, 3, 4])], "notes.bin", { type: "application/octet-stream" });
    await user.upload(input, uploaded);
    expect(await screen.findByText(/notes.bin · 4 字节/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /发送文件/ }));
    await vi.waitFor(() => expect(sendFile).toHaveBeenCalledOnce());
    const [bytes, name, options] = sendFile.mock.calls[0] as unknown as [Uint8Array, string, { mime?: string }];
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
    expect(name).toBe("notes.bin");
    expect(options.mime).toBe("application/octet-stream");
    expect(await screen.findByRole("status")).toHaveTextContent("文件已投递");
  });
});
