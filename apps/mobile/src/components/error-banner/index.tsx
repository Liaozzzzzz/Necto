import React from 'react';
import {Text, View, type StyleProp, type ViewStyle} from 'react-native';
import styles from './styles';

export function ErrorBanner({
  message,
  style,
}: {
  message: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.errorBanner, style]} accessibilityRole="alert">
      <Text style={styles.errorMark}>!</Text>
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}

export default ErrorBanner;
