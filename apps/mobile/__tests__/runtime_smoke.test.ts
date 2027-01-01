import { MobileRuntime } from '@/services/runtime';

test('runtime reports a readable error when the native module is absent', async () => {
  const runtime = new MobileRuntime();
  await runtime.init();
  expect(runtime.getSnapshot().phase).toBe('error');
  expect(runtime.getSnapshot().error).toContain('暂不可用');
});
