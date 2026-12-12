/**
 * File and location bubbles, and the drawer that creates them. The two rules
 * these pin: coordinates and filenames are rendered only through their
 * dedicated cards (never the raw-JSON fallback), and NO map tile is fetched
 * to draw a location — the card is text, the map is a tap away in Apple Maps.
 *
 * Harness copied from ChatThread.vault.test.tsx.
 */

import React from 'react';
import { StyleSheet, Text, TextInput } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { groupedCell, groupedList } from '../src/ui/recipes';
import { Icon } from '../src/ui/Icon';
import { ThemeProvider, themeTokens, type Look } from '../src/theme';
import { clockLabel } from '../src/time';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: { instances: Map<string, FakeDb>; reset: () => void };
  }
).__sqlite;

const T0 = new Date('2026-07-25T12:00:00').getTime();

const FILE_IN = {
  msgId: '01FILEIN',
  peerId: 'peer-1',
  direction: 'in',
  body: JSON.stringify({
    tcm: 'file',
    att: 'blob-9',
    key: 'a2V5',
    name: 'lease-agreement.pdf',
    size: 2 * 1024 * 1024,
    mime: 'application/pdf',
  }),
  ts: T0,
  status: 'received',
};

/** A name carrying a right-to-left override: the classic extension spoof. */
const FILE_SPOOF = {
  msgId: '01FILESPOOF',
  peerId: 'peer-1',
  direction: 'in',
  body: JSON.stringify({
    tcm: 'file',
    att: 'blob-8',
    key: 'a2V5',
    name: 'holiday\u202Egnp.exe',
    size: 4096,
    mime: 'application/octet-stream',
  }),
  ts: T0 + 30_000,
  status: 'received',
};

const LOC_OUT = {
  msgId: '01LOCOUT',
  peerId: 'peer-1',
  direction: 'out',
  body: JSON.stringify({ tcm: 'loc', lat: 37.33182, lng: -122.03118 }),
  ts: T0 + 60_000,
  status: 'sent',
};

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    if (String(sql).includes('FROM messages')) {
      return { rows: [FILE_IN, FILE_SPOOF, LOC_OUT] };
    }
    return base(sql, params);
  });
});

afterEach(async () => {
  await db.close();
});

async function renderThread(mode: 'light' | 'dark' = 'light', look: Look = 'blue'): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <ChatThreadScreen
          peerId="peer-1"
          onBack={jest.fn()}
          onOpenPeerProfile={jest.fn()}
          onOpenPhoto={jest.fn()}
        />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function renderedText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(require('react-native').Text)
    .map(n =>
      Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? ''),
    )
    .join('\n');
}

test('a file renders as a named card, a location as a card — never raw JSON', async () => {
  const tree = await renderThread();
  const text = renderedText(tree);

  expect(text).toContain('lease-agreement.pdf');
  expect(text).toContain('Location');
  expect(text).toContain('Open in Maps');
  // The sentinel proves neither body hit the raw-text fallback.
  expect(text).not.toContain('"tcm"');
  // Coordinates are never printed as text either.
  expect(text).not.toContain('37.33182');
});

test.each(['present_failed', 'busy'])('a refused document preview (%s) offers another tap', async code => {
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    if (sql.includes('FROM attachments')) {
      return { rows: [{ msgId: FILE_IN.msgId, direction: 'in', state: 'ready', dataB64: 'eA==', b64len: 4 }] };
    }
    return base(sql, params);
  });
  const { previewFile } = jest.requireMock('tacendum-attach') as { previewFile: jest.Mock };
  previewFile.mockClear().mockRejectedValueOnce(Object.assign(new Error('native detail'), { code }));
  const tree = await renderThread();
  try {
    const card = () => tree.root.findAll(
      node => typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityLabel.startsWith('them, Document, lease-agreement.pdf,') &&
        node.props.accessibilityLabel.endsWith(clockLabel(FILE_IN.ts)) && node.props.onPress,
    )[0]!;
    await ReactTestRenderer.act(async () => card().props.onPress());
    expect(previewFile).toHaveBeenCalledWith('eA==', 'lease-agreement.pdf');
    expect(renderedText(tree)).toContain('Tap to retry');
    expect(renderedText(tree)).not.toContain('native detail');

    await ReactTestRenderer.act(async () => card().props.onPress());
    expect(previewFile).toHaveBeenCalledTimes(2);
    expect(renderedText(tree)).not.toContain('Tap to retry');
  } finally {
    await ReactTestRenderer.act(() => tree.unmount());
  }
});

test('a refused document picker reaches the existing document error', async () => {
  const { pickDocument } = jest.requireMock('tacendum-attach') as { pickDocument: jest.Mock };
  pickDocument.mockRejectedValueOnce(Object.assign(new Error('native detail'), { code: 'present_failed' }));
  const tree = await renderThread();
  try {
    const plus = tree.root.findAllByProps({ testID: 'composer-attach' }).find(n => n.props.onPress)!;
    await ReactTestRenderer.act(async () => plus.props.onPress());
    const document = tree.root.findAllByProps({ testID: 'attach-document' }).find(n => n.props.onPress)!;
    await ReactTestRenderer.act(async () => document.props.onPress());
    expect(renderedText(tree)).toContain('The document wasn’t sent. Check your connection and try again.');
    expect(renderedText(tree)).not.toContain('native detail');
  } finally {
    await ReactTestRenderer.act(() => tree.unmount());
  }
});

test('the location card opens Apple Maps and fetches nothing itself', async () => {
  const { Linking } = require('react-native');
  const spy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  const tree = await renderThread();

  const card = tree.root
    .findAllByProps({ accessibilityLabel: `You, Shared location, opens in Maps, ${clockLabel(LOC_OUT.ts)}, Sent` })
    .find(n => n.props.onPress);
  expect(card).toBeDefined();
  await ReactTestRenderer.act(async () => {
    card!.props.onPress();
  });

  expect(spy).toHaveBeenCalledTimes(1);
  const url = spy.mock.calls[0]![0] as string;
  expect(url.startsWith('https://maps.apple.com/?ll=37.331820,-122.031180')).toBe(true);
  spy.mockRestore();
});

test('the drawer offers four icon tiles, named', async () => {
  const tree = await renderThread();
  const plus = tree.root
    .findAllByProps({ testID: 'composer-attach' })
    .find(n => n.props.onPress);
  if (plus) {
    await ReactTestRenderer.act(async () => {
      plus.props.onPress();
    });
  } else {
    // Fall back: open the drawer through the Composer's expand control by
    // accessibility state if the testID differs.
    const toggles = tree.root
      .findAllByProps({ accessibilityState: { expanded: false } })
      .filter(n => n.props.onPress);
    await ReactTestRenderer.act(async () => {
      toggles[0]!.props.onPress();
    });
  }
  const text = renderedText(tree);
  expect(text).toContain('Photos');
  expect(text).toContain('Camera');
  expect(text).toContain('Document');
  expect(text).toContain('Location');
  // The promise the icons could be read as making sits behind the drawer's
  // ⓘ: absent until asked for, present once asked — the house
  // InfoDisclosure pattern.
  expect(text).not.toContain('aren’t saved to your Photos');
  const about = tree.root
    .findAllByProps({ testID: 'attach-about' })
    .find(n => n.props.onPress);
  await ReactTestRenderer.act(async () => {
    about!.props.onPress();
  });
  expect(renderedText(tree)).toContain('aren’t saved to your Photos');
  // Every tile keeps its full description for a screen reader.
  const camera = tree.root
    .findAllByProps({ testID: 'attach-camera' })
    .find(n => n.props.accessibilityHint);
  expect(camera?.props.accessibilityHint).toBe('Not saved to your Photos');
});

test('a bidi-override filename is stripped before it is drawn', () => {
  // U+202E reverses everything after it, so "holiday<RLO>gnp.exe" READS as
  // "holidayexe.png" — a document pretending to be a picture. The character
  // never reaches the renderer.
  return renderThread().then(tree => {
    const text = renderedText(tree);
    expect(text).not.toContain('\u202E');
    expect(text).toContain('holidaygnp.exe');
  });
});

test('MY OWN structured row offers no Edit and no Copy — there are no words to rewrite', async () => {
  // Deliberately the OUTBOUND row: Edit only ever appears on your own
  // messages, so an inbound fixture would pass this whatever the gate says.
  // Editing a structured row used to replace the whole envelope with typed
  // text on BOTH phones, leaving any attachment row behind pointing at
  // nothing; Copy wrote an empty string.
  const tree = await renderThread();
  const bubble = tree.root
    .findAllByProps({ testID: 'msg-01LOCOUT' })
    .find(n => n.props.onLongPress);
  expect(bubble).toBeDefined();
  await ReactTestRenderer.act(async () => {
    bubble!.props.onLongPress();
  });

  // The rail IS open — a control that belongs there proves it.
  expect(
    tree.root.findAllByProps({ testID: 'reply-01LOCOUT' }).length +
      tree.root.findAllByProps({ testID: 'remove-01LOCOUT' }).length,
  ).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ testID: 'edit-01LOCOUT' })).toHaveLength(0);
  expect(tree.root.findAllByProps({ testID: 'copy-01LOCOUT' })).toHaveLength(0);
});

describe.each(['light', 'dark'] as const)('the %s composer', mode => {
  test.each(['blue', 'green'] as const)('keeps the pill outline and fill through focus in %s', async look => {
    const tree = await renderThread(mode, look);
    const t = themeTokens(mode, look);
    const input = tree.root.findByType(TextInput);
    const field = {
      ...t.type.input, borderRadius: t.radius.composer, minHeight: t.layout.composerHeight,
      maxHeight: t.layout.composerMaxHeight,
      backgroundColor: t.color.paperLayer, borderColor: t.color.lineInput, borderWidth: t.hairline,
    };
    const tray = StyleSheet.flatten(tree.root.findByProps({ testID: 'composer-tray' }).props.style);
    expect(tray.backgroundColor).toBe('transparent');
    const pill = tree.root.findByProps({ testID: 'composer-field' });
    expect(pill.findByType(TextInput)).toBe(input);
    expect(pill.findByProps({ testID: 'composer-emoji' })).toBeDefined();
    expect(StyleSheet.flatten(input.props.style).paddingEnd).toBeGreaterThanOrEqual(t.layout.touchTarget);
    expect(tray.borderTopWidth ?? t.space.s0).toBe(t.space.s0);
    expect(StyleSheet.flatten(input.props.style)).toMatchObject(field);
    await ReactTestRenderer.act(() => input.props.onFocus());
    expect(StyleSheet.flatten(input.props.style)).toMatchObject(field);
    await ReactTestRenderer.act(() => input.props.onBlur?.());
    expect(StyleSheet.flatten(input.props.style)).toMatchObject(field);
    expect(input.props.multiline).toBe(true);
    expect(StyleSheet.flatten(input.props.style).height).toBeUndefined();
    expect(input.props.cursorColor).toBe(t.color.pine);
    await ReactTestRenderer.act(() => tree.unmount());
  });

  test.each(['blue', 'green'] as const)('draws the attachment, mic and send discs in %s', async look => {
    const tree = await renderThread(mode, look);
    const t = themeTokens(mode, look);
    const control = (id: string) => tree.root.findAllByProps({ testID: id }).find(n => n.props.onPress)!;
    const glyph = (id: string, name: string) => control(id).findAllByType(Icon).find(n => n.props.name === name)!;
    const style = (id: string) => {
      const raw = control(id).props.style;
      return StyleSheet.flatten(typeof raw === 'function' ? raw({ pressed: false }) : raw);
    };
    expect(style('composer-attach')).toMatchObject({
      width: t.layout.sendDisc, height: t.layout.sendDisc,
      borderRadius: t.radius.circle, backgroundColor: t.color.paperLayer,
    });
    expect(glyph('composer-attach', 'add').props).toMatchObject({ size: t.layout.icon.action, color: t.color.pine });
    expect(style('composer-emoji')).toMatchObject({ width: t.layout.touchTarget, height: t.layout.touchTarget });
    expect(glyph('composer-emoji', 'happy-outline').props).toMatchObject({ size: t.layout.icon.action, color: t.color.pine });
    const disc = { width: t.layout.sendDisc, height: t.layout.sendDisc, borderRadius: t.radius.circle };
    expect(style('composer-mic')).toMatchObject({ ...disc, backgroundColor: t.color.pine });
    expect(glyph('composer-mic', 'mic-outline').props).toMatchObject({ size: t.layout.icon.action, color: t.color.onPine });
    expect(tree.root.findAllByProps({ testID: 'attach-camera' })).toHaveLength(0);
    await ReactTestRenderer.act(() => tree.root.findByType(TextInput).props.onChangeText('Hello'));
    expect(tree.root.findAllByProps({ testID: 'composer-mic' })).toHaveLength(0);
    expect(style('composer-send')).toMatchObject({ ...disc, backgroundColor: t.color.pine });
    expect(glyph('composer-send', 'arrow-up').props).toMatchObject({ size: t.layout.icon.action, color: t.color.onPine });
    expect(control('composer-send').props.accessibilityState.disabled).toBe(false);
    await ReactTestRenderer.act(() => tree.unmount());
  });
});

test('attach choices keep their names in an action grid on a grouped cell', async () => {
  const tree = await renderThread();
  const t = themeTokens();
  const plus = tree.root.findAllByProps({ testID: 'composer-attach' }).find(n => n.props.onPress)!;
  await ReactTestRenderer.act(() => plus.props.onPress());
  const drawer = tree.root.findByProps({ testID: 'composer-attach-drawer' });
  expect(StyleSheet.flatten(drawer.props.style)).toMatchObject(groupedList(t));
  const cell = drawer.findByProps({ testID: 'composer-attach-actions' });
  expect(StyleSheet.flatten(cell.props.style)).toMatchObject({
    backgroundColor: groupedCell(t).backgroundColor, borderRadius: groupedCell(t).borderRadius,
  });
  for (const id of ['attach-library', 'attach-camera', 'attach-document', 'attach-location']) {
    const action = cell.findAllByProps({ testID: id }).find(n => n.props.style && typeof n.props.style !== 'function')!;
    expect(StyleSheet.flatten(action.props.style).minHeight).toBe(t.layout.rowHeight);
    expect(StyleSheet.flatten(action.findByType(Text).props.style)).toMatchObject({ ...t.type.bodyStrong, color: t.color.pine });
    const icon = action.findByType(Icon);
    expect(icon.props).toMatchObject({ size: t.layout.icon.action, color: t.color.onAccentTint });
    let disc = icon.parent;
    while (disc && !StyleSheet.flatten(disc.props.style)?.backgroundColor) disc = disc.parent;
    expect(StyleSheet.flatten(disc?.props.style)).toMatchObject({
      width: t.layout.actionDisc, height: t.layout.actionDisc, borderRadius: t.radius.circle,
      backgroundColor: t.color.accentTint,
    });
  }
  await ReactTestRenderer.act(() => tree.unmount());
});
