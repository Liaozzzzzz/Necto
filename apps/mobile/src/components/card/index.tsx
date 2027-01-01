import React, { type PropsWithChildren, type ReactNode } from 'react';
import { Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { Divider } from '@/components/divider';
import styles from './styles';

export type CardSize = 'default' | 'small';
export type CardVariant = 'outlined' | 'borderless';

export interface CardProps {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** Ant-style header title. A string uses the shared title type style. */
  title?: ReactNode;
  /** Small uppercase label above the title, mirroring the desktop Card. */
  eyebrow?: ReactNode;
  /** Smaller secondary copy underneath the title. */
  description?: ReactNode;
  /** Header action area, right-aligned (filters, links or icon buttons). */
  extra?: ReactNode;
  /** Footer below the body, separated by a hairline. */
  footer?: ReactNode;
  /** Equal-width actions at the bottom, separated by vertical hairlines. */
  actions?: ReactNode[];
  size?: CardSize;
  /** `outlined` keeps the card stroke; `borderless` removes it. */
  variant?: CardVariant;
  /** Whether the header/footer/actions hairlines are shown. Defaults to true. */
  divider?: boolean;
  titleStyle?: StyleProp<TextStyle>;
  headerStyle?: StyleProp<ViewStyle>;
  bodyStyle?: StyleProp<ViewStyle>;
  /** `compact` keeps horizontal padding but lets rows own vertical rhythm. */
  bodyPadding?: 'default' | 'compact';
  footerStyle?: StyleProp<ViewStyle>;
  actionsStyle?: StyleProp<ViewStyle>;
}

function renderText(node: ReactNode, style: StyleProp<TextStyle>) {
  if (typeof node === 'string' || typeof node === 'number') return <Text style={style}>{node}</Text>;
  return node;
}

/**
 * Shared card surface following Ant Design Card's anatomy: optional head
 * (title + extra), body, footer and equal-width bottom actions. Legacy usages
 * that only pass children keep the original padded single-view layout.
 */
export function Card({
  children,
  style,
  testID,
  title,
  eyebrow,
  description,
  extra,
  footer,
  actions,
  size = 'default',
  variant = 'outlined',
  divider = true,
  titleStyle,
  headerStyle,
  bodyStyle,
  bodyPadding = 'default',
  footerStyle,
  actionsStyle,
}: PropsWithChildren<CardProps>) {
  const hasHeader = eyebrow !== undefined || title !== undefined || description !== undefined || extra !== undefined;
  const hasBody = React.Children.toArray(children).length > 0;
  const hasFooter = footer !== undefined;
  const hasActions = Boolean(actions && actions.length > 0);
  const hasContent = hasBody || hasFooter || hasActions;

  // Keep the old simple Card visuals for the many body-only usages.
  if (!hasHeader && !hasFooter && !hasActions) {
    return (
      <View testID={testID} style={[styles.card, variant === 'borderless' && styles.borderless, style]}>
        {children}
      </View>
    );
  }

  return (
    <View
      testID={testID}
      style={[styles.card, styles.structuredCard, variant === 'borderless' && styles.borderless, style]}
    >
      {hasHeader ? (
        <>
          <View style={[styles.header, divider && hasContent && styles.headerDivider, headerStyle]}>
            <View style={styles.headerMain}>
              {eyebrow !== undefined ? renderText(eyebrow, styles.eyebrow) : null}
              {title !== undefined
                ? renderText(title, [styles.title, size === 'small' && styles.titleSmall, titleStyle])
                : null}
              {description !== undefined ? (
                <Text style={[styles.description, size === 'small' && styles.descriptionSmall]}>{description}</Text>
              ) : null}
            </View>
            {extra !== undefined ? <View style={styles.extra}>{extra}</View> : null}
          </View>
        </>
      ) : null}

      {hasBody ? (
        <View
          style={[
            styles.body,
            size === 'small' && styles.bodySmall,
            bodyPadding === 'compact' && styles.bodyCompact,
            bodyStyle,
          ]}
        >
          {children}
        </View>
      ) : null}

      {hasFooter ? (
        <>
          {divider ? <Divider spacing="none" style={styles.divider} /> : null}
          <View style={[styles.footer, footerStyle]}>{renderText(footer, styles.footerText)}</View>
        </>
      ) : null}

      {hasActions ? (
        <>
          {divider ? <Divider spacing="none" style={styles.divider} /> : null}
          <View style={[styles.actions, actionsStyle]}>
            {actions!.map((action, index) => (
              <View key={index} style={[styles.action, index > 0 && divider && styles.actionDivider]}>
                {action}
              </View>
            ))}
          </View>
        </>
      ) : null}
    </View>
  );
}

export default Card;
