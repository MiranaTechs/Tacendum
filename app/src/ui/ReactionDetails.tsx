import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme';
import { CloseGlyph } from './AttachGlyph';
import { TextAction } from './primitives';
import { card } from './recipes';

export interface ReactionDetailPerson {
  /** Stable local key only. It is never rendered or spoken. */
  key: string;
  label: string;
}

interface Props {
  msgId: string;
  emoji: string;
  people: ReactionDetailPerson[];
  includesMine: boolean;
  disabled: boolean;
  onClose: () => void;
  onChange: () => void;
  onRemove: () => void;
}

/** A compact surface attached to the reaction summary it explains. */
export function ReactionDetails({
  msgId,
  emoji,
  people,
  includesMine,
  disabled,
  onClose,
  onChange,
  onRemove,
}: Props) {
  const t = useTheme();
  const count = people.length;
  return (
    <View
      testID={`reaction-details-${msgId}`}
      style={[card(t), styles.panel, { width: t.layout.railWidth, marginTop: t.space.s2 }]}
    >
      <View style={[styles.header, { gap: t.space.s4 }]}>
        <Text
          style={[
            t.type.sectionTitle,
            styles.heading,
            { color: t.color.inkMuted },
          ]}
        >
          {emoji} {count} {count === 1 ? 'reaction' : 'reactions'}
        </Text>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close reaction details"
          testID={`reaction-close-${msgId}`}
          style={({ pressed }) => [
            styles.close,
            { borderRadius: t.radius.circle, width: t.layout.touchTarget, minHeight: t.layout.touchTarget },
            pressed && { backgroundColor: t.color.pineWash },
          ]}
        >
          <CloseGlyph size={t.layout.icon.chevron} color={t.color.inkMuted} />
        </Pressable>
      </View>
      <ScrollView nestedScrollEnabled style={styles.peopleScroll} contentContainerStyle={{ gap: t.space.s3, paddingBottom: t.space.s4 }}>
        {people.map(person => (
          <Text
            key={person.key}
            style={[t.type.body, { color: t.color.inkBody }]}
          >
            {person.label}
          </Text>
        ))}
      </ScrollView>
      <View style={[styles.actions, { borderTopColor: t.color.lineSoft, borderTopWidth: t.hairline, gap: t.space.s1 }]}>
        <TextAction
          label={includesMine ? 'Change' : 'Add reaction'}
          testID={
            includesMine ? `reaction-change-${msgId}` : `reaction-add-${msgId}`
          }
          disabled={disabled}
          onPress={onChange}
        />
        {includesMine ? (
          <TextAction
            label="Remove"
            tone="danger"
            testID={`reaction-remove-${msgId}`}
            disabled={disabled}
            onPress={onRemove}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { maxWidth: '92%' },
  header: { flexDirection: 'row', alignItems: 'center' },
  heading: { flex: 1, flexShrink: 1 },
  close: { alignItems: 'center', justifyContent: 'center' },
  peopleScroll: { maxHeight: 220 },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
});
