import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { SyncSection } from '@/pages/settings/SyncSettings';
import type { RuntimeSnapshot } from '@/services/runtime';

function snapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    phase: 'online',
    paired: true,
    revoked: false,
    transport: 'quic',
    error: null,
    deviceId: 'a'.repeat(32),
    model: 'Test phone',
    deviceName: 'Android · Test phone',
    devices: [],
    history: [],
    batteryIgnored: false,
    notificationListenerEnabled: true,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
    lanEnabled: true,
    lanNetworks: null,
    lanPort: 0,
    ...overrides,
  };
}

test('the allowed-network list is hidden after LAN direct mode is turned off', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<SyncSection snapshot={snapshot()} onBack={jest.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(JSON.stringify(renderer!.toJSON())).toContain('允许使用的网络');

  await act(async () => {
    renderer!.update(<SyncSection snapshot={snapshot({ lanEnabled: false })} onBack={jest.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const page = JSON.stringify(renderer!.toJSON());
  expect(page).not.toContain('允许使用的网络');
  expect(page).toContain('开启局域网');

  await act(async () => {
    renderer?.unmount();
  });
});
