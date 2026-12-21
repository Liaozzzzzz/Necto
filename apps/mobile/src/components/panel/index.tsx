import React, {type PropsWithChildren} from 'react';
import {View, type StyleProp, type ViewStyle} from 'react-native';
import styles from './styles';

export function Panel({
  children,
  style,
}: PropsWithChildren<{style?: StyleProp<ViewStyle>}>) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export default Panel;
