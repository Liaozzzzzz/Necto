import React from 'react';
import {Keyboard, Pressable, Text, View} from 'react-native';
import type {BottomTabBarProps} from '@react-navigation/bottom-tabs';
import {TabIcon} from '@/components/tab-icon';
import {C} from '@/constants/theme';
import {CONNECTED_TABS, type ConnectedTab} from '@/constants/tabs';
import styles from './styles';

export function ConnectedTabBar({
  state,
  navigation,
  insets,
}: BottomTabBarProps) {
  return (
    <View
      style={[styles.tabBar, {paddingBottom: Math.max(insets.bottom, 7)}]}
      accessibilityRole="tablist"
      accessibilityLabel="主导航">
      {state.routes.map((route, index) => {
        const key = route.name as ConnectedTab;
        const item = CONNECTED_TABS.find(candidate => candidate.key === key);
        if (!item) {
          return null;
        }

        const active = state.index === index;
        const onPress = () => {
          const event = navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });
          if (!active && !event.defaultPrevented) {
            Keyboard.dismiss();
            navigation.navigate(route.name, route.params);
          }
        };

        return (
          <Pressable
            key={route.key}
            testID={`tab-${item.key}`}
            accessibilityRole="tab"
            accessibilityLabel={item.label}
            accessibilityState={{selected: active}}
            onPress={onPress}
            style={({pressed}) => [styles.tab, pressed && styles.tabPressed]}>
            <View
              testID={`tab-icon-surface-${item.key}`}
              style={styles.tabGlyphWrap}>
              <TabIcon
                name={item.key}
                active={active}
                color={active ? C.accent : C.muted}
              />
            </View>
            <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export default ConnectedTabBar;
