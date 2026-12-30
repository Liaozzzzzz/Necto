import React, {type PropsWithChildren} from 'react';
import {View, type StyleProp, type ViewStyle} from 'react-native';
import styles from './styles';

export function Panel({
  children,
  style,
  testID,
}: PropsWithChildren<{style?: StyleProp<ViewStyle>; testID?: string}>) {
  return (
    <View testID={testID} style={[styles.card, style]}>
      {children}
    </View>
  );
}

export default Panel;
