import React, { type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { EmptyIllustration, type EmptyIllustrationName } from './illustrations';
import styles from './styles';

export function Empty({
  illustration = 'inbox',
  title,
  description,
  action,
}: {
  illustration?: EmptyIllustrationName;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <View style={styles.emptyState}>
      <View style={styles.emptyIllustration}>
        <EmptyIllustration name={illustration} />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyDescription}>{description}</Text>
      {action ? <View style={styles.emptyAction}>{action}</View> : null}
    </View>
  );
}

export default Empty;
