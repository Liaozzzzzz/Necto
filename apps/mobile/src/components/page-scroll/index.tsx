import React, {type PropsWithChildren, useRef} from 'react';
import {ScrollView} from 'react-native';
import {useScrollToTop} from '@react-navigation/native';
import styles from './styles';

/** Shared scrolling surface for every connected page. */
export function PageScroll({children}: PropsWithChildren) {
  const scrollRef = useRef<ScrollView>(null);
  useScrollToTop(scrollRef);

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scrollView}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      showsVerticalScrollIndicator={false}>
      {children}
    </ScrollView>
  );
}

export default PageScroll;
