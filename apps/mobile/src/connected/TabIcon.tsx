import React from 'react';
import {StyleSheet, View} from 'react-native';
import {C} from '../theme';
import type {ConnectedTab} from './tabs';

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

const styles = StyleSheet.create({
  canvas: {
    width: 24,
    height: 24,
    position: 'relative',
  },
  gridCell: {
    position: 'absolute',
    width: 8,
    height: 8,
    borderWidth: 2,
    borderRadius: 2.5,
  },
  clockFace: {
    position: 'absolute',
    top: 2,
    left: 2,
    width: 20,
    height: 20,
    borderWidth: 2,
    borderRadius: 10,
  },
  clockMinute: {
    position: 'absolute',
    top: 5.5,
    left: 11,
    width: 2,
    height: 6.5,
    borderRadius: 1,
  },
  clockHour: {
    position: 'absolute',
    top: 11,
    left: 11,
    width: 6,
    height: 2,
    borderRadius: 1,
  },
  deviceScreen: {
    position: 'absolute',
    top: 3,
    left: 2,
    width: 20,
    height: 13.5,
    borderWidth: 2,
    borderRadius: 3.5,
  },
  deviceNeck: {
    position: 'absolute',
    top: 16,
    left: 10.5,
    width: 3,
    height: 4.5,
    borderRadius: 1,
  },
  deviceBase: {
    position: 'absolute',
    top: 20,
    left: 6,
    width: 12,
    height: 2,
    borderRadius: 1,
  },
  sendPlane: {
    position: 'absolute',
    top: 5,
    left: 2,
    width: 0,
    height: 0,
    borderTopWidth: 7,
    borderBottomWidth: 7,
    borderLeftWidth: 18,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
  },
  sendFold: {
    position: 'absolute',
    top: 10.5,
    left: 7.5,
    width: 9,
    height: 2,
    borderRadius: 1,
    transform: [{rotate: '-30deg'}],
  },
  sliderRail: {
    position: 'absolute',
    left: 3,
    right: 3,
    height: 2,
    borderRadius: 1,
  },
  sliderKnob: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderWidth: 2,
    borderRadius: 3,
    backgroundColor: C.card,
  },
});
