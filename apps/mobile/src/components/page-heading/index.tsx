import React from 'react';
import {Text, View} from 'react-native';
import {ui} from '@/styles/common.styles';
import styles from './styles';

export function PageHeading({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description?: string;
}) {
  return (
    <View style={styles.pageHeading}>
      <Text style={ui.eyebrow}>{eyebrow}</Text>
      <Text style={styles.pageTitle}>{title}</Text>
      {description ? (
        <Text style={styles.pageDescription}>{description}</Text>
      ) : null}
    </View>
  );
}

export default PageHeading;
