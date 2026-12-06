/**
 * "Old AI connections", drawn as the rest of Settings is, in both modes:
 * each group's heading is the grouped heading, its rows stand in one cell of
 * the grouped list, a row's name is in the body type and its state in the
 * secondary type, a hairline from the words' left edge separates two rows,
 * and the ID field is the shared text field, standing in a cell.
 */
import React from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as legacyAgents from '../src/legacyAgents';
import type { Leftovers } from '../src/legacyAgents';
import { ThemeProvider, themeTokens, type Theme, type TypeRole } from '../src/theme';
import { LEGACY_AGENTS_COPY, LegacyAgentsSection } from '../src/ui/LegacyAgentsSection';
import {
  field,
  fieldFocused,
  groupedCell,
  groupedHeading,
  groupedRow,
  placeholderColor,
} from '../src/ui/recipes';

const COPY = LEGACY_AGENTS_COPY;

const ALL: Leftovers = {
  machines: [
    { id: 'm-connected', name: 'Build box', state: 'connected' },
    { id: 'm-retired', name: 'Laptop helper', state: 'disconnected' },
  ],
  sharing: [{ id: 'a-granted', name: 'Notes agent' }],
  prompts: [],
};

type Style = Record<string, unknown>;

function flat(style: unknown): Style {
  return (StyleSheet.flatten(style as never) ?? {}) as Style;
}

function words(node: ReactTestRenderer.ReactTestInstance): string {
  return React.Children.toArray(node.props.children).join('');
}

function expectRole(style: Style, t: Theme, role: TypeRole): void {
  const want = t.type[role] as Style;
  for (const key of ['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'fontFamily']) {
    expect([role, key, style[key]]).toEqual([role, key, want[key]]);
  }
}

beforeEach(() => {
  jest.spyOn(legacyAgents, 'loadLeftovers').mockResolvedValue(ALL);
  jest.spyOn(legacyAgents, 'loadWithdrawalCandidates').mockResolvedValue([]);
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function render(mode: 'light' | 'dark') {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <LegacyAgentsSection />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function isCell(node: ReactTestRenderer.ReactTestInstance, t: Theme): boolean {
  return node.type === View && (() => {
    const style = flat(node.props.style);
    return (
      style.backgroundColor === t.color.paperLayer &&
      style.borderRadius === t.radius.card &&
      style.marginHorizontal === groupedCell(t).marginHorizontal
    );
  })();
}

describe.each(['light', 'dark'] as const)('in %s', mode => {
  const t = themeTokens(mode);

  test('each group is its grouped heading, then one cell holding its rows', async () => {
    const tree = await render(mode);
    const headings = tree.root.findAll(
      n => n.type === Text && n.props.accessibilityRole === 'header' && n.props.accessible === true,
    );
    expect(headings.map(words)).toEqual([
      COPY.machinesHeader,
      COPY.sharingHeader,
      COPY.byIdHeader,
    ]);
    for (const heading of headings) {
      expect(flat(heading.props.style)).toMatchObject(groupedHeading(t) as Style);
    }
    const cells = tree.root.findAll(n => isCell(n, t));
    expect(
      cells.map(cell =>
        cell
          .findAll(n => n.type === View && typeof n.props.testID === 'string')
          .map(n => n.props.testID as string)
          .filter(id => /^legacy-(machine|sharing)-[^-]+(-[^-]+)?$/.test(id) || id === 'legacy-withdraw-id-input'),
      ),
    ).toEqual([
      ['legacy-machine-m-connected', 'legacy-machine-m-retired'],
      ['legacy-sharing-a-granted'],
      [],
    ]);
    // The form's cell holds the field.
    expect(cells[2]!.findAllByType(TextInput)).toHaveLength(1);
  });

  test('a row: the name in body, its state in secondary and the muted ink, a hairline from the words between rows', async () => {
    const tree = await render(mode);
    const rows = ['legacy-machine-m-connected', 'legacy-machine-m-retired'].map(
      id => tree.root.find(n => n.type === View && n.props.testID === id),
    );
    rows.forEach((row, index) => {
      expect(flat(row.props.style).minHeight).toBe(groupedRow(t).minHeight);
      const [name, state] = row.findAllByType(Text);
      expectRole(flat(name!.props.style), t, 'body');
      expect(flat(name!.props.style).color).toBe(t.color.inkStrong);
      expectRole(flat(state!.props.style), t, 'secondary');
      expect(flat(state!.props.style).color).toBe(t.color.inkMuted);
      // The box that holds the row's words: the first View inside the row.
      const body = row.findAll(n => n.type === View && n !== row)[0]!;
      const line = flat(body.props.style);
      if (index === 0) {
        expect(line.borderTopWidth).toBe(0);
      } else {
        expect(line.borderTopWidth).toBeGreaterThan(0);
        expect(line.borderTopColor).toBe(t.color.lineSoft);
      }
    });
  });

  test('the ID field is the shared text field, outlined in pine while focused', async () => {
    const tree = await render(mode);
    const input = tree.root.findByType(TextInput);
    expect(flat(input.props.style)).toEqual(flat(field(t)));
    expect(input.props.placeholder).toBe(COPY.idPlaceholder);
    expect(input.props.placeholderTextColor).toBe(placeholderColor(t));
    await ReactTestRenderer.act(async () => input.props.onFocus());
    expect(flat(tree.root.findByType(TextInput).props.style)).toEqual(
      flat([field(t), fieldFocused(t)]),
    );
  });

  test('the lead stands in line with the cells’ words', async () => {
    const tree = await render(mode);
    const lead = tree.root.find(
      n => n.type === Text && n.props.testID === 'legacy-agents-lead',
    );
    expect(flat(lead.props.style).marginHorizontal).toBe(
      (groupedCell(t).marginHorizontal as number) + (groupedRow(t).paddingLeft as number),
    );
  });
});
