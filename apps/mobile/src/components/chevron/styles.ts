import {StyleSheet} from 'react-native';

const styles = StyleSheet.create({
  chevron: {borderTopWidth: 1.5, borderRightWidth: 1.5},
  right: {transform: [{rotate: '45deg'}]},
  left: {transform: [{rotate: '-135deg'}]},
});

export default styles;
