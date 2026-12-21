import React from 'react';
import {View} from 'react-native';
import {C} from '@/constants/theme';
import type {ConnectedTab} from '@/constants/tabs';
import styles from './styles';

const GRID_CELLS = [
  {top: 3, left: 3},
  {top: 3, left: 13},
  {top: 13, left: 3},
  {top: 13, left: 13},
];

const SLIDERS = [
  {railTop: 6, knobLeft: 6},
  {railTop: 11, knobLeft: 13},
  {railTop: 16, knobLeft: 7},
];

/**
 * The five primary navigation icons share one 24px canvas. Each icon has an
 * outlined inactive state and a filled active state, like WeChat's tab bar.
 * They are drawn from Views so the set does not depend on platform fonts.
 */
export function TabIcon({
  name,
  active,
  color,
}: {
  name: ConnectedTab;
  active: boolean;
  color: string;
}) {
  return (
    <View
      testID={`tab-icon-${name}`}
      style={styles.canvas}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {name === 'overview' ? (
        GRID_CELLS.map((cell, index) => (
          <View
            key={index}
            style={[
              styles.gridCell,
              cell,
              {borderColor: color},
              active && {backgroundColor: color},
            ]}
          />
        ))
      ) : name === 'history' ? (
        <>
          <View
            style={[
              styles.clockFace,
              {borderColor: color},
              active && {backgroundColor: color},
            ]}
          />
          <View
            style={[
              styles.clockMinute,
              {backgroundColor: active ? C.card : color},
            ]}
          />
          <View
            style={[
              styles.clockHour,
              {backgroundColor: active ? C.card : color},
            ]}
          />
        </>
      ) : name === 'send' ? (
        <>
          <View style={[styles.sendPlane, {borderLeftColor: color}]} />
          <View style={[styles.sendFold, {backgroundColor: C.card}]} />
        </>
      ) : name === 'devices' ? (
        <>
          <View
            style={[
              styles.deviceScreen,
              {borderColor: color},
              active && {backgroundColor: color},
            ]}
          />
          <View style={[styles.deviceNeck, {backgroundColor: color}]} />
          <View style={[styles.deviceBase, {backgroundColor: color}]} />
        </>
      ) : (
        SLIDERS.map((slider, index) => (
          <React.Fragment key={index}>
            <View
              style={[
                styles.sliderRail,
                {top: slider.railTop, backgroundColor: color},
              ]}
            />
            <View
              style={[
                styles.sliderKnob,
                {
                  top: slider.railTop - 2,
                  left: slider.knobLeft,
                  borderColor: color,
                },
                active && {backgroundColor: color},
              ]}
            />
          </React.Fragment>
        ))
      )}
    </View>
  );
}

export default TabIcon;
