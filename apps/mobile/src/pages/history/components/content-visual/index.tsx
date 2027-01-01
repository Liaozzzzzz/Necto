import React, { useEffect, useState } from 'react';
import { Image, View } from 'react-native';
import type { HistoryEntry } from '@/services/serialization';
import { Icon, type IconName } from '@/components';
import { C } from '@/constants/theme';
import { useHistoryImageUri } from '@/hooks';
import { contentCategoryOf, type ContentCategory } from '@/utils';
import styles from './styles';

function toneFor(category: ContentCategory): {
  backgroundColor: string;
  color: string;
} {
  if (category === 'link' || category === 'rtf') {
    return { backgroundColor: C.goldSoft, color: C.gold };
  }
  if (category === 'html') {
    return { backgroundColor: C.infoSoft, color: C.info };
  }
  if (category === 'file') {
    return { backgroundColor: C.vermilionSoft, color: C.vermilion };
  }
  if (category === 'text' || category === 'image') {
    return { backgroundColor: C.accentSoft, color: C.accent };
  }
  return { backgroundColor: C.paperQuiet, color: C.muted };
}

function Glyph({ category, color, size }: { category: ContentCategory; color: string; size: number }) {
  return <Icon name={CONTENT_ICON_NAMES[category]} size={Math.round(size * 0.54)} color={color} />;
}

const CONTENT_ICON_NAMES: Record<ContentCategory, IconName> = {
  text: 'text',
  link: 'link',
  html: 'html',
  rtf: 'rich-text',
  image: 'image',
  color: 'color',
  file: 'file',
};

/**
 * The leading visual of a content row. Images show their own thumbnail and
 * colours show the colour itself; every other type falls back to a local
 * vector glyph so no platform emoji or icon font is required.
 */
function ContentVisualImpl({ entry, size = 44 }: { entry: HistoryEntry; size?: number }) {
  const category = contentCategoryOf(entry);
  const imageUri = useHistoryImageUri(entry);
  const [imageFailed, setImageFailed] = useState(false);
  const shape = {
    width: size,
    height: size,
    borderRadius: Math.round(size * 0.27),
  };

  useEffect(() => {
    setImageFailed(false);
  }, [entry.id, imageUri]);

  if (category === 'image' && imageUri && !imageFailed) {
    return (
      <View
        testID="content-visual-image"
        style={[styles.frame, styles.imageFrame, shape]}
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Image
          testID="content-visual-image-preview"
          source={{ uri: imageUri }}
          style={[styles.image, { borderRadius: shape.borderRadius - 1 }]}
          resizeMode="cover"
          onError={() => setImageFailed(true)}
        />
      </View>
    );
  }

  if (category === 'color' && entry.text?.trim()) {
    return (
      <View
        testID="content-visual-color"
        style={[styles.frame, styles.colorFrame, shape]}
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View
          testID="content-visual-color-swatch"
          style={[styles.colorSwatch, { backgroundColor: entry.text.trim() }]}
        />
      </View>
    );
  }

  const tone = toneFor(category);
  return (
    <View
      testID={`content-visual-${category}`}
      style={[styles.frame, shape, { backgroundColor: tone.backgroundColor }]}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Glyph category={category} color={tone.color} size={size} />
    </View>
  );
}

export const ContentVisual = React.memo(
  ContentVisualImpl,
  (previous, next) => previous.entry === next.entry && previous.size === next.size,
);

export default ContentVisual;
