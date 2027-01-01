import { radius, typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
  },
  triggerPressed: { opacity: 0.65 },
  disabled: { opacity: 0.45 },
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(13, 32, 26, 0.32)',
  },
  sheet: {
    maxHeight: '72%',
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    backgroundColor: C.card,
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.22,
    shadowRadius: 28,
    elevation: 16,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    borderBottomWidth: 1,
    borderBottomColor: C.divider,
    paddingHorizontal: 8,
  },
  action: {
    minWidth: 64,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    paddingHorizontal: 8,
  },
  actionPressed: { opacity: 0.6 },
  actionText: { ...typeScale.label, color: C.muted },
  actionTextConfirm: { color: C.accent, fontWeight: '700' },
  sheetTitle: {
    flex: 1,
    ...typeScale.label,
    fontWeight: '700',
    color: C.ink,
    textAlign: 'center',
  },
  options: { flexGrow: 0 },
  optionsContent: { paddingHorizontal: 8, paddingVertical: 6, gap: 2 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  optionSelected: { backgroundColor: C.accentSoft },
  optionPressed: { backgroundColor: C.paperQuiet },
  optionBody: { flex: 1, minWidth: 0 },
  optionLabel: { ...typeScale.label, fontWeight: '600', color: C.muted },
  optionLabelSelected: { color: C.ink },
  optionHint: { ...typeScale.caption, color: C.faint, marginTop: 1 },
}));

export default styles;
