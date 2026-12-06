/**
 * The call picker's choices are person rows, drawn the way every list of
 * people in the app is drawn, with the checkbox they always had.
 *
 * A row: the checkbox, the person's circle at the person size, the name in
 * the body role, at least the row height, and a hairline between rows that
 * starts at the name's left edge. The checkbox is the table's checkbox, its
 * outline the token for a control only its outline identifies, filled in
 * pine with an onPine check when set. The panel's texts keep their roles and
 * its main action is the shared primary button. What the picker does, and
 * every word on it, is held by the suites that test its behaviour.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { CALL_CAP_COPY } from '../src/screens/GroupCallScreen';
import { Avatar } from '../src/ui/Avatar';
import { CallPicker } from '../src/ui/CallPicker';
import { Icon } from '../src/ui/Icon';
import { PrimaryButton, TextAction } from '../src/ui/primitives';
import { ThemeProvider, themeTokens, type TypeRole } from '../src/theme';

const ANA = '01J0000000000000000000000A';
const BEN = '01J0000000000000000000000B';
const CARA = '01J0000000000000000000000C';

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  ReactTestRenderer.act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

function picker(mode: 'light' | 'dark' = 'light', cap = 6) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <CallPicker
          candidates={[
            { peerId: ANA, name: 'Ana Lee' },
            { peerId: BEN, name: null },
            { peerId: CARA, name: 'Cara' },
          ]}
          cap={cap}
          maxHeight={400}
          onCancel={jest.fn()}
          onStart={jest.fn()}
        />
      </ThemeProvider>,
    );
  });
  mounted.push(tree);
  return tree;
}

type Node = ReactTestRenderer.ReactTestInstance;

function flat(node: Node, pressed = false): Record<string, unknown> {
  const style = node.props.style;
  return (StyleSheet.flatten(
    typeof style === 'function' ? style({ pressed }) : style,
  ) ?? {}) as Record<string, unknown>;
}

/** The pressable row for a person: the composite that owns the press. */
function row(tree: ReactTestRenderer.ReactTestRenderer, peerId: string): Node {
  return tree.root.findAll(
    n => n.props.testID === `call-picker-row-${peerId}` && typeof n.props.style === 'function',
  )[0]!;
}

function text(scope: Node, words: string): Node {
  const found = scope.findAll(
    n => n.type === Text && [n.props.children].flat().join('') === words,
  );
  expect(found).toHaveLength(1);
  return found[0]!;
}

function expectRole(node: Node, role: TypeRole, t = themeTokens('light')): void {
  expect(flat(node)).toMatchObject(t.type[role]);
}

/** The checkbox: the first outlined native View inside the row. */
function box(r: Node): Node {
  return r.findAll(
    n => String(n.type) === 'View' && flat(n).borderWidth !== undefined,
  )[0]!;
}

describe('a call picker row is a person row', () => {
  it('draws the person’s circle at the person size, before the name in the body role', () => {
    const t = themeTokens('light');
    const tree = picker();
    for (const [peerId, shown, letters] of [
      [ANA, 'Ana Lee', undefined],
      [BEN, 'Someone', '?'],
      [CARA, 'Cara', undefined],
    ] as const) {
      const r = row(tree, peerId);
      const avatars = r.findAllByType(Avatar);
      expect(avatars).toHaveLength(1);
      expect(avatars[0]!.props).toMatchObject({
        peerId,
        displayName: shown,
        size: t.layout.avatar.person,
      });
      // Someone with no name is lettered "?", never with their ID.
      expect(avatars[0]!.props.monogramOverride).toBe(letters);
      const name = text(r, shown);
      expectRole(name, 'body');
      expect(flat(name).color).toBe(t.color.inkBody);
      expect(flat(r).minHeight).toBeGreaterThanOrEqual(t.layout.rowHeight);
    }
    expect(text(row(tree, ANA), 'AL')).toBeDefined();
    expect(text(row(tree, BEN), '?')).toBeDefined();
  });

  it('draws a hairline between rows that starts at the name’s left edge', () => {
    for (const mode of ['light', 'dark'] as const) {
      const t = themeTokens(mode);
      const tree = picker(mode);
      const edges = [ANA, BEN, CARA].map((peerId, i) => {
        const r = row(tree, peerId);
        const name = text(r, ['Ana Lee', 'Someone', 'Cara'][i]!);
        // The name's own box carries the line, so it starts where the name does.
        return flat(name.parent!);
      });
      expect(edges[0]!.borderTopWidth ?? 0).toBe(0);
      for (const edge of edges.slice(1)) {
        expect(edge.borderTopWidth).toBe(StyleSheet.hairlineWidth);
        expect(edge.borderTopColor).toBe(t.color.lineSoft);
        expect(edge.alignSelf).toBe('stretch');
      }
    }
  });

  it('draws the table’s checkbox: outlined when empty, pine with an onPine check when set', () => {
    for (const mode of ['light', 'dark'] as const) {
      const t = themeTokens(mode);
      const tree = picker(mode);
      const empty = flat(box(row(tree, ANA)));
      expect(empty).toMatchObject({
        width: t.layout.checkbox,
        height: t.layout.checkbox,
        borderRadius: t.radius.checkbox,
        borderColor: t.color.lineField,
        backgroundColor: 'transparent',
      });
      expect(row(tree, ANA).findAllByType(Icon)).toHaveLength(0);
      ReactTestRenderer.act(() => row(tree, ANA).props.onPress());
      const set = flat(box(row(tree, ANA)));
      expect(set).toMatchObject({
        width: t.layout.checkbox,
        height: t.layout.checkbox,
        borderRadius: t.radius.checkbox,
        borderColor: t.color.pine,
        backgroundColor: t.color.pine,
      });
      const check = row(tree, ANA).findAllByType(Icon);
      expect(check).toHaveLength(1);
      expect(check[0]!.props).toMatchObject({ name: 'checkmark', color: t.color.onPine });
    }
  });

  it('keeps a full row receding: a soft checkbox edge and the muted name', () => {
    const t = themeTokens('light');
    const tree = picker('light', 1);
    const r = row(tree, CARA);
    expect(flat(box(r)).borderColor).toBe(t.color.lineSoft);
    expect(flat(text(r, 'Cara')).color).toBe(t.color.inkMuted);
  });
});

describe('the call picker panel', () => {
  it('keeps its texts in their roles, Cancel a text action and Start call the primary button', () => {
    const t = themeTokens('light');
    const tree = picker('light', 1);
    expectRole(text(tree.root, 'Who to call'), 'rowTitle');
    expectRole(text(tree.root, '1 of 1, including you'), 'counter');
    expectRole(text(tree.root, CALL_CAP_COPY), 'compactBody');
    expect(
      tree.root.findAllByType(TextAction).map(n => n.props.testID),
    ).toEqual(['call-picker-cancel']);
    expect(
      tree.root.findAllByType(PrimaryButton).map(n => n.props.testID),
    ).toEqual(['call-picker-start']);
    const panel = tree.root.findAll(
      n => n.props.testID === 'call-picker' && typeof n.type === 'string',
    )[0]!;
    expect(flat(panel).paddingHorizontal).toBe(t.layout.gutter);
  });
});
