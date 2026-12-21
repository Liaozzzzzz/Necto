import React from 'react';
import {Text, View} from 'react-native';
import {C} from '@/constants/theme';
import styles from './styles';

export function DirectionTag({outgoing}: {outgoing: boolean}) {
  return (
    <View style={[styles.tag, outgoing ? styles.tagOut : styles.tagIn]}>
      <Text style={[styles.tagText, {color: outgoing ? C.accent : C.gold}]}>
        {outgoing ? '发送' : '收到'}
      </Text>
    </View>
  );
}

export default DirectionTag;
