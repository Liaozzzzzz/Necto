import { describe, expect, it } from 'vitest';
import { makeFileItem } from '@/test/fixtures';
import { buildFileTasks } from '@/lib/tasks';

describe('buildFileTasks', () => {
  it('keeps independent upload progress for every multi-recipient target', () => {
    const item = makeFileItem({
      direction: 'out',
      delivery_state: 'sending',
      size_bytes: 8_388_608,
      bytes_done: 2_097_152,
      targets: [
        { peer_id: 'a'.repeat(32), peer_name: 'OnePlus', state: 'sending', updated_at_ms: 1, bytes_done: 3_145_728 },
        { peer_id: 'b'.repeat(32), peer_name: 'vivo', state: 'sending', updated_at_ms: 1, bytes_done: 1_048_576 },
      ],
    });
    const tasks = buildFileTasks([item], 5);
    expect(tasks).toHaveLength(2);
    expect(tasks.map((task) => task.transferredBytes)).toEqual([3_145_728, 1_048_576]);
  });
});
