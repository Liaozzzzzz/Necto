import {
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSessionState,
} from '@necto/core-ts';
import {MobileRuntime, friendlyConnectionError} from '@/services/runtime';
import type {StoredBinding} from '@/services/serialization';

test('mobile connection errors do not expose WebSocket or dial details', () => {
  const messages = [
    friendlyConnectionError(new Error('websocket transport error')),
    friendlyConnectionError(
      new Error(
        'wss: dial ws://192.168.31.65:8080/ws/v1: dial tcp 192.168.31.65:8080: connect: connection refused',
      ),
    ),
    friendlyConnectionError(new Error('websocket closed (1006)')),
  ];
  for (const message of messages) {
    expect(message).toContain('无法连接服务器');
    expect(message).not.toMatch(/websocket|wss:|dial tcp|1006/i);
  }
});

test('mobile connection timeouts suggest checking the server and network', () => {
  const message = friendlyConnectionError(
    new Error('quic: timeout waiting for HelloAck'),
  );
  expect(message).toContain('连接服务器超时');
  expect(message).toContain('检查当前网络');
  expect(message).not.toContain('HelloAck');
});

test('the mobile reconnect loop publishes a friendly error instead of the WSS message', async () => {
  const runtime = new MobileRuntime();
  const hub = generateIdentity();
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: StoredBinding;
    state: DeviceSessionState;
    openTransport(): Promise<never>;
    connect(): Promise<void>;
    clearReconnectTimer(): void;
  };
  internal.identity = generateIdentity();
  internal.binding = {
    url: 'ws://127.0.0.1:8080/ws/v1',
    deviceId: encodeBase64(hub.deviceId),
    ed25519Public: encodeBase64(hub.ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  internal.state = {
    nextSeq: 1,
    keys: [{epoch: 1, key: new Uint8Array(32).fill(2)}],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
  };
  jest
    .spyOn(internal, 'openTransport')
    .mockRejectedValue(new Error('websocket transport error'));
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

  await internal.connect();

  expect(runtime.getSnapshot().error).toBe(
    '暂时无法连接服务器。请确认服务器已开机并正在运行 Necto 服务。Necto 会自动重试。',
  );
  expect(runtime.getSnapshot().phase).toBe('offline');
  internal.clearReconnectTimer();
  warn.mockRestore();
});
