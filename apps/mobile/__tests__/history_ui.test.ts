import {StyleSheet} from 'react-native';
import buttonStyles from '@/components/button/styles';
import confirmDialogStyles from '@/components/confirm-dialog/styles';
import directionTagStyles from '@/components/direction-tag/styles';
import rowStyles from '@/pages/history/components/clipboard-row/styles';
import detailStyles from '@/pages/history/components/clipboard-detail/styles';

test('clipboard direction and kind tags share the same box metrics', () => {
  const directionTag = StyleSheet.flatten(directionTagStyles.tag);
  const kindBadge = StyleSheet.flatten(detailStyles.kindBadge);

  expect(directionTag).toMatchObject({
    borderWidth: kindBadge.borderWidth,
    borderRadius: kindBadge.borderRadius,
    paddingHorizontal: kindBadge.paddingHorizontal,
    paddingVertical: kindBadge.paddingVertical,
    minWidth: kindBadge.minWidth,
    minHeight: kindBadge.minHeight,
  });
  expect(directionTagStyles.tagText).toMatchObject({
    fontSize: detailStyles.kindBadgeText.fontSize,
    lineHeight: detailStyles.kindBadgeText.lineHeight,
    fontWeight: detailStyles.kindBadgeText.fontWeight,
  });
});

test('history row metadata and icon labels share centered row alignment', () => {
  expect(rowStyles.entryTop.alignItems).toBe('center');
  expect('marginTop' in StyleSheet.flatten(rowStyles.topMeta)).toBe(false);
  expect(rowStyles.detailHint).toMatchObject({
    flexDirection: 'row',
    alignItems: 'center',
  });
  expect('alignSelf' in StyleSheet.flatten(directionTagStyles.tag)).toBe(false);
  expect(buttonStyles.content).toMatchObject({
    flexDirection: 'row',
    alignItems: 'center',
  });
});

test('confirmation dialog actions are grouped on the right', () => {
  expect(confirmDialogStyles.actions.justifyContent).toBe('flex-end');
});
