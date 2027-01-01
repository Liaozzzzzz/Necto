import { StyleSheet } from 'react-native';
import buttonStyles from '@/components/button/styles';
import dialogStyles from '@/components/dialog/styles';
import swipeRowStyles, { SWIPE_ACTION_WIDTH } from '@/components/swipe-action-row/styles';
import tagStyles from '@/components/tag/styles';
import rowStyles from '@/pages/history/components/content-row/styles';
import detailStyles from '@/pages/history/components/content-detail/styles';

test('content labels all use the shared Tag metrics instead of local badge styles', () => {
  expect(StyleSheet.flatten(tagStyles.tag)).toMatchObject({
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
  });
  expect(StyleSheet.flatten(tagStyles.medium)).toMatchObject({
    borderRadius: 999,
    minHeight: 24,
    paddingHorizontal: 9,
    paddingVertical: 3,
  });
  expect('kindTag' in rowStyles).toBe(false);
  expect('kindTagText' in rowStyles).toBe(false);
  expect('kindBadge' in detailStyles).toBe(false);
  expect('kindBadgeText' in detailStyles).toBe(false);
});

test('content rows keep visual, information and details in three columns', () => {
  expect(StyleSheet.flatten(rowStyles.swipeRow)).toMatchObject({
    position: 'relative',
    overflow: 'hidden',
  });
  expect(StyleSheet.flatten(rowStyles.content)).toMatchObject({
    flexDirection: 'row',
    alignItems: 'center',
  });
  expect(StyleSheet.flatten(rowStyles.detailsColumn)).toMatchObject({
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
  });
  expect(StyleSheet.flatten(rowStyles.titleRow)).toMatchObject({
    flexDirection: 'row',
    alignItems: 'center',
  });
  expect('pinnedBadge' in rowStyles).toBe(false);
  expect(buttonStyles.content).toMatchObject({
    flexDirection: 'row',
    alignItems: 'center',
  });
});

test('the global swipe action row uses icon-over-label columns', () => {
  expect(StyleSheet.flatten(swipeRowStyles.actionTray)).toMatchObject({
    height: '100%',
    flexDirection: 'row',
  });
  expect(SWIPE_ACTION_WIDTH).toBe(58);
  expect(StyleSheet.flatten(swipeRowStyles.swipeAction)).toMatchObject({
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
  });
});

test('confirmation dialog actions are grouped on the right', () => {
  expect(dialogStyles.actions.justifyContent).toBe('flex-end');
});
