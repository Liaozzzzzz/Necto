import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  flex: { flex: 1 },
  permissionRow: { marginTop: 4 },
  permissionLabel: { fontSize: 12, fontWeight: '600', color: C.ink },
  permissionValue: { fontSize: 12, color: C.muted, marginTop: 2 },
}));
export default styles;
