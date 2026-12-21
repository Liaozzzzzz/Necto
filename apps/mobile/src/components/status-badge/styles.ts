import {StyleSheet} from 'react-native';

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginLeft: 10,
  },
  badgeText: {fontSize: 11, fontWeight: '600'},
  dot: {width: 7, height: 7, borderRadius: 4, marginRight: 5},
});

export default styles;
