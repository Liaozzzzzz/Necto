import React, {type PropsWithChildren, type ReactNode} from 'react';
import {
  Pressable,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import {C} from '@/constants/theme';
import {Icon} from '../icons';
import styles from './styles';

export interface ListProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Ant-Design-style surface for grouped rows. It only owns the shared card
 * shell; each row keeps its own content and interaction through ListItem.
 */
function ListRoot({children, style, testID}: PropsWithChildren<ListProps>) {
  return (
    <View testID={testID} style={[styles.list, style]}>
      {children}
    </View>
  );
}

export interface ListItemProps {
  title: ReactNode;
  description?: ReactNode;
  prefix?: ReactNode;
  extra?: ReactNode;
  suffix?: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  divider?: boolean;
  arrow?: boolean;
  style?: StyleProp<ViewStyle>;
  titleStyle?: StyleProp<TextStyle>;
  descriptionStyle?: StyleProp<TextStyle>;
  titleNumberOfLines?: number;
  descriptionNumberOfLines?: number;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityValue?: {text?: string};
}

function isTextContent(value: ReactNode): value is string | number {
  return typeof value === 'string' || typeof value === 'number';
}

/**
 * One row of a List. Clickable rows expose the same button semantics and
 * pressed state everywhere, while non-interactive rows render as a plain View.
 */
export function ListItem({
  title,
  description,
  prefix,
  extra,
  suffix,
  onPress,
  disabled = false,
  divider = false,
  arrow = false,
  style,
  titleStyle,
  descriptionStyle,
  titleNumberOfLines,
  descriptionNumberOfLines,
  testID,
  accessibilityLabel,
  accessibilityHint,
  accessibilityValue,
}: ListItemProps) {
  const content = (
    <>
      {prefix !== null && prefix !== undefined ? (
        <View style={styles.prefix}>{prefix}</View>
      ) : null}
      <View style={styles.body}>
        {isTextContent(title) ? (
          <Text
            numberOfLines={titleNumberOfLines}
            style={[styles.title, titleStyle]}>
            {title}
          </Text>
        ) : (
          title
        )}
        {description !== null && description !== undefined ? (
          isTextContent(description) ? (
            <Text
              numberOfLines={descriptionNumberOfLines}
              style={[styles.description, descriptionStyle]}>
              {description}
            </Text>
          ) : (
            description
          )
        ) : null}
      </View>
      {extra !== null && extra !== undefined ? (
        <View style={styles.extra}>{extra}</View>
      ) : null}
      {suffix !== null && suffix !== undefined ? (
        <View style={styles.suffix}>{suffix}</View>
      ) : arrow ? (
        <View style={styles.suffix}>
          <Icon name="chevron-right" size={16} color={C.faint} />
        </View>
      ) : null}
    </>
  );

  const baseStyle = [
    styles.item,
    divider && styles.itemDivider,
    disabled && styles.itemDisabled,
    style,
  ];

  if (onPress) {
    return (
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityValue={accessibilityValue}
        accessibilityState={{disabled}}
        disabled={disabled}
        onPress={disabled ? undefined : onPress}
        style={({pressed}) => [
          baseStyle,
          pressed && !disabled && styles.itemPressed,
        ]}>
        {content}
      </Pressable>
    );
  }

  return (
    <View testID={testID} style={baseStyle}>
      {content}
    </View>
  );
}

/** Also expose the Ant-like compound form: <List.Item title="…" />. */
export const List = Object.assign(ListRoot, {Item: ListItem});

export default List;
