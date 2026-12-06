import React, { useState } from 'react';
import {
  I18nManager,
  Text,
  View,
  type LayoutChangeEvent,
  type TextProps,
} from 'react-native';
import type { MessageRow } from '../db';
import type { Theme } from '../theme';
import { TickGlyph } from '../ui/TickGlyph';
import { STATUS_WORD } from './constants';
import { tickStatusOf } from './format';
import { stylesFor } from './styles';

export interface MessageMetaProps {
  theme: Theme;
  msgId: string;
  clock: string;
  out: boolean;
  status?: MessageRow['status'];
  edited?: string;
}

export function MessageMeta({
  theme: t,
  msgId,
  clock,
  out,
  status,
  edited,
  placement = 'below',
  standalone,
  onLayout,
}: MessageMetaProps & {
  placement?: 'below' | 'inline' | 'media';
  standalone?: boolean;
  onLayout?: (event: LayoutChangeEvent) => void;
}): React.JSX.Element {
  const styles = stylesFor(t);
  const media = placement === 'media';
  const color = media
    ? t.color.mediaInk
    : status === 'error' ? t.color.inkMuted : out ? t.color.bubbleOutMeta : t.color.bubbleInMeta;
  const mark = out && status && status !== 'error' && status !== 'received' ? status : null;
  return (
    <View
      testID={`message-meta-${msgId}`}
      onLayout={onLayout}
      pointerEvents={placement === 'below' ? undefined : 'none'}
      accessible={standalone}
      accessibilityLabel={standalone ? (mark ? `${clock}, ${STATUS_WORD[mark]}` : clock) : undefined}
      accessibilityElementsHidden={!standalone}
      importantForAccessibility={standalone ? 'yes' : 'no-hide-descendants'}
      style={[
        styles.messageMeta,
        placement === 'inline' && styles.inlineMeta,
        media && styles.mediaMeta,
      ]}
    >
      {edited ? (
        <Text
          testID={`edited-${msgId}`}
          style={[t.type.timeStatus, styles.metaClock, { color: out ? t.color.onBubbleOutMuted : t.color.inkMuted }]}
        >
          {edited}
        </Text>
      ) : null}
      <Text
        testID={`message-time-${msgId}`}
        style={[t.type.timeStatus, styles.metaClock, { color }]}
      >
        {clock}
      </Text>
      {mark ? (
        <View testID={`status-${msgId}-${mark}`}>
          <TickGlyph
            status={tickStatusOf(mark)}
            color={media ? t.color.mediaInkMuted : t.color.onBubbleOutTick}
            readColor={media ? t.color.mediaInk : t.color.bubbleOutReadTick}
            size={t.type.compactBody.fontSize}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Use the native line box, not a character count. Until both boxes have
 * been measured, the time has its own line and cannot cover any words. */
export function MessageWords({
  words,
  meta,
  maxWidth,
}: {
  words: React.ReactElement<TextProps>;
  meta: MessageMetaProps;
  maxWidth: number;
}): React.JSX.Element {
  const [line, setLine] = useState<{ x: number; width: number; height: number; single: boolean }>();
  const [textWidth, setTextWidth] = useState(0);
  const [metaSize, setMetaSize] = useState({ width: 0, height: 0 });
  const gap = meta.theme.space.s3;
  const minWidth = line?.single && metaSize.width > 0
    ? Math.min(maxWidth, Math.ceil(line.width + gap + metaSize.width))
    : undefined;
  const trailingRoom = line && (I18nManager.isRTL ? line.x : textWidth - line.x - line.width);
  const inline = line !== undefined && trailingRoom !== undefined && textWidth > 0 &&
    metaSize.width > 0 && trailingRoom >= gap + metaSize.width && metaSize.height <= line.height;
  return (
    <View style={minWidth === undefined ? undefined : { minWidth }}>
      {React.cloneElement(words, {
        onLayout: e => setTextWidth(e.nativeEvent.layout.width),
        onTextLayout: e => {
          const lines = e.nativeEvent.lines;
          const last = lines[lines.length - 1];
          const next = last && { x: last.x, width: last.width, height: last.height, single: lines.length === 1 };
          setLine(prev =>
            prev?.x === next?.x && prev?.width === next?.width &&
            prev?.height === next?.height && prev?.single === next?.single ? prev : next,
          );
        },
      })}
      <MessageMeta
        {...meta}
        placement={inline ? 'inline' : 'below'}
        onLayout={e => {
          const { width, height } = e.nativeEvent.layout;
          setMetaSize(prev => prev.width === width && prev.height === height ? prev : { width, height });
        }}
      />
    </View>
  );
}
