import React, {type ReactNode} from 'react';
import {Text, View, type LayoutChangeEvent} from 'react-native';
import {C} from '@/constants/theme';
import {ui} from '@/styles/common.styles';
import {Button} from '../button';
import {Icon} from '../icons';
import {
  PageHeaderCollapsedContext,
  PageHeaderTitleLayoutContext,
} from '../page-scroll';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

export function PageHeading({
  eyebrow,
  title,
  description,
  action,
  showBack = false,
  onBack,
  backLabel,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  action?: ReactNode;
  /** Show the built-in header back control. */
  showBack?: boolean;
  onBack?: () => void;
  /** Accessible name for the built-in header back control. */
  backLabel?: string;
}) {
  const {t} = useTranslation();
  const collapsed = React.useContext(PageHeaderCollapsedContext);
  const reportTitleLayout = React.useContext(PageHeaderTitleLayoutContext);
  const handleTitleLayout = (event: LayoutChangeEvent) => {
    reportTitleLayout?.(event.nativeEvent.layout.y);
  };
  const backButton =
    showBack && onBack ? (
      <Button
        testID="page-heading-back"
        iconOnly
        color="primary"
        fill="outline"
        shape="rounded"
        size="mini"
        label={backLabel ?? t('common:back')}
        icon={
          <Icon
            name="chevron-left"
            color={C.accent}
            size={15}
            strokeWidth={2.2}
          />
        }
        onPress={onBack}
      />
    ) : null;

  if (collapsed) {
    return (
      <View style={[styles.pageHeading, styles.pageHeadingCollapsed]}>
        {backButton}
        <Text
          style={styles.pageTitleCollapsed}
          numberOfLines={1}
          onLayout={handleTitleLayout}>
          {title}
        </Text>
        {action}
      </View>
    );
  }
  return (
    <View style={styles.pageHeading}>
      <View style={styles.pageHeadingTopline}>
        <View style={styles.pageHeadingLead}>
          {backButton}
          <Text style={[ui.eyebrow, styles.pageEyebrow]}>{eyebrow}</Text>
        </View>
        {action ? <View style={styles.pageHeadingAction}>{action}</View> : null}
      </View>
      <Text style={styles.pageTitle} onLayout={handleTitleLayout}>
        {title}
      </Text>
      {description ? (
        <Text style={styles.pageDescription}>{description}</Text>
      ) : null}
    </View>
  );
}

export default PageHeading;
