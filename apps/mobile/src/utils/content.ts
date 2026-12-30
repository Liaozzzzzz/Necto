import {
  ContentType,
  classifyText,
} from '@necto/core-ts';
import type {HistoryEntry} from '@/services/serialization';

export type ContentCategory =
  | 'text'
  | 'link'
  | 'html'
  | 'rtf'
  | 'image'
  | 'color'
  | 'file';

/** Mirrors the content-type order shared by the clients and sync policy. */
export const CONTENT_CATEGORIES: ReadonlyArray<ContentCategory> = [
  'text',
  'link',
  'html',
  'rtf',
  'image',
  'file',
  'color',
];

export const CONTENT_CATEGORY_LABELS: Record<ContentCategory, string> = {
  text: 'common:text',
  link: 'common:link',
  html: 'common:html',
  rtf: 'common:rich-text',
  image: 'common:images',
  file: 'common:files',
  color: 'common:color',
};

const IMAGE_FILE_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i;

function isImageFileEntry(
  entry: Pick<HistoryEntry, 'name' | 'mime'>,
): boolean {
  return entry.mime?.trim().toLowerCase().startsWith('image/') === true ||
    IMAGE_FILE_EXTENSIONS.test(entry.name ?? '');
}

/** Translation key for a protocol ContentType value. */
export function contentTypeLabelKey(type: number): string {
  switch (type) {
    case ContentType.Text:
      return CONTENT_CATEGORY_LABELS.text;
    case ContentType.Link:
      return CONTENT_CATEGORY_LABELS.link;
    case ContentType.HTML:
      return CONTENT_CATEGORY_LABELS.html;
    case ContentType.RichText:
      return CONTENT_CATEGORY_LABELS.rtf;
    case ContentType.Image:
      return CONTENT_CATEGORY_LABELS.image;
    case ContentType.Color:
      return CONTENT_CATEGORY_LABELS.color;
    case ContentType.File:
      return CONTENT_CATEGORY_LABELS.file;
    default:
      return 'services:runtime.unknown-content-type';
  }
}

/** The single filter dimension used by the content list. */
export function contentCategoryOf(entry: HistoryEntry): ContentCategory {
  if (entry.kind === 'file') return isImageFileEntry(entry) ? 'image' : 'file';
  switch (entry.clipKind) {
    case 'png':
      return 'image';
    case 'html':
      return 'html';
    case 'rtf':
      return 'rtf';
    default: {
      const type = classifyText(entry.text ?? '');
      if (type === ContentType.Link) return 'link';
      if (type === ContentType.Color) return 'color';
      return 'text';
    }
  }
}
