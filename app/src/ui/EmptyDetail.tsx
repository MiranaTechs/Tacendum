import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type * as db from '../db';
import { useTheme } from '../theme';
import { QuietRoom } from './QuietRoom';

const COPY = {
  line: 'Select a chat',
};

interface Props {
  /** The open account's profile, as the host hands it. The pane draws
   * nobody, so it does not read it. */
  profile: db.ProfileRow | null;
}

/**
 * The wide shell's empty DETAIL pane: what the right
 * pane shows beside the Chats or Calls list when no conversation is open.
 * Beside the Settings root the pane is plain ground instead, because this
 * surface's one sentence asks for a chat. The empty-state icon over one
 * line, and deliberately quiet beyond it: the empty
 * LIST already teaches how to reach someone, so this surface holds one
 * instruction and no second lesson.
 *
 * This surface shows NO routed content, which is a security fact, not just
 * a visual one: it contributes no entry to the visible-surface list
 * (`wideVisibleSurface(list, null, …)`), so a screenshot taken over it
 * disclosed nothing and no notice is manufactured.
 */
export function EmptyDetail(_props: Props) {
  const t = useTheme();
  return (
    <View
      style={[styles.root, { backgroundColor: t.color.paperGround }]}
      testID="empty-detail"
    >
      {/* Decorative here (no accessibilityLabel): the line below is the
          surface's whole sentence, and VoiceOver should hear it once. */}
      <QuietRoom />
      <Text style={[t.type.body, styles.line, { color: t.color.inkMuted }]}>
        {COPY.line}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  line: { marginTop: 16, textAlign: 'center' },
});
