import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  canvas: {
    width: 24,
    height: 24,
    position: 'relative',
  },
  gridCell: {
    position: 'absolute',
    width: 8,
    height: 8,
    borderWidth: 2,
    borderRadius: 2.5,
  },
  clockFace: {
    position: 'absolute',
    top: 2,
    left: 2,
    width: 20,
    height: 20,
    borderWidth: 2,
    borderRadius: 10,
  },
  clockMinute: {
    position: 'absolute',
    top: 5.5,
    left: 11,
    width: 2,
    height: 6.5,
    borderRadius: 1,
  },
  clockHour: {
    position: 'absolute',
    top: 11,
    left: 11,
    width: 6,
    height: 2,
    borderRadius: 1,
  },
  deviceScreen: {
    position: 'absolute',
    top: 3,
    left: 2,
    width: 20,
    height: 13.5,
    borderWidth: 2,
    borderRadius: 3.5,
  },
  deviceNeck: {
    position: 'absolute',
    top: 16,
    left: 10.5,
    width: 3,
    height: 4.5,
    borderRadius: 1,
  },
  deviceBase: {
    position: 'absolute',
    top: 20,
    left: 6,
    width: 12,
    height: 2,
    borderRadius: 1,
  },
  sliderRail: {
    position: 'absolute',
    left: 3,
    right: 3,
    height: 2,
    borderRadius: 1,
  },
  sliderKnob: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderWidth: 2,
    borderRadius: 3,
    backgroundColor: C.card,
  },
});
export default styles;
