/**
 * The Settings detail sections remain rotor stops.
 *
 * Each section's name is a small label at the left above its group, and it
 * is offered to the VoiceOver rotor's Headings navigator, so reaching a
 * later section does not mean swiping past every row above it. The
 * category home is a set of buttons. Details with multiple sections expose
 * only the section headings that belong to them; a single-section detail
 * already has its ScreenHeader title.
 *
 * This suite asserts the exact SET of headings, not merely that some
 * exist. An unrelated row claiming this role would be a regression, and so
 * would a missing section.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { FIELD_MODE_COPY } from '../src/fieldModeCopy';
import * as lock from '../src/lock';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';

const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

let tree: ReactTestRenderer.ReactTestRenderer;

async function render(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen
        onBack={() => {}}
        onOpenLinkedDevices={() => {}}
        onOpenAccountEmail={() => {}}
      />,
    );
  });
}

async function press(testID: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    (
      tree.root
        .findAllByProps({ testID })
        .find(node => node.props.onPress !== undefined)!.props
        .onPress as () => void
    )();
  });
}

interface Rendered {
  type?: string;
  props?: Record<string, unknown>;
  children?: unknown[];
}

/** The text under a rendered node, in order. */
function textOf(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (node === null || typeof node !== 'object') return [];
  const n = node as Rendered;
  return (n.children ?? []).flatMap(textOf);
}

/** Every node the rotor would offer as a heading. */
function headingNodes(): Rendered[] {
  const out: Rendered[] = [];
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    const n = node as Rendered;
    if (
      n.props?.accessibilityRole === 'header' &&
      n.props?.accessible === true
    ) {
      out.push(n);
    }
    for (const child of n.children ?? []) walk(child);
  };
  walk(tree.toJSON());
  return out;
}

/** Every node the rotor would offer as a heading, by the label it reads. */
function headings(): string[] {
  return headingNodes().map(n => textOf(n).join(' '));
}

const CATEGORY_SECTIONS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['settings-category-account', []],
  // Sentence case: no all-capitals labels. The Field Mode heading comes
  // from its own copy deck.
  ['settings-category-privacy', [FIELD_MODE_COPY.sectionLabel, 'App Lock', 'Screen']],
  ['settings-category-chats', ['Chats', 'Calls']],
  ['settings-category-notifications', []],
  ['settings-category-appearance', []],
  ['settings-category-about', []],
];

beforeEach(() => {
  keychain.clear();
  session.setMode('real');
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('each category detail exposes its exact rotor headings in reading order', async () => {
  expect(FIELD_MODE_COPY.sectionLabel).toBe('Field Mode');
  await lock.setup('123456');
  await render();

  for (const [category, sections] of CATEGORY_SECTIONS) {
    await press(category);
    expect(headings()).toEqual(sections);
    await press('settings-back');
  }
});

test('a section heading is a small label at the left above its group, with no rule beside it', async () => {
  await lock.setup('123456');
  await render();

  for (const [category, sections] of CATEGORY_SECTIONS) {
    await press(category);
    const nodes = headingNodes();
    // The heading is the label itself: a Text, not a row that centres the
    // label between two rules.
    expect(nodes.map(n => n.type)).toEqual(sections.map(() => 'Text'));
    for (const node of nodes) {
      const style = StyleSheet.flatten(node.props!.style as never) as {
        textAlign?: string;
      };
      expect(style.textAlign ?? 'auto').not.toBe('center');
    }
    await press('settings-back');
  }
});

test('category tiles are not headings, and nothing else in a detail claims to be one', async () => {
  await lock.setup('123456');
  await render();
  expect(headings()).toEqual([]);

  for (const [category, sections] of CATEGORY_SECTIONS) {
    await press(category);
    expect(headings()).toHaveLength(sections.length);
    await press('settings-back');
  }
});

test('a sub-step offers no section stops at all', async () => {
  // The falsifier the opt-in argument needs: the role travels with the
  // labels this screen renders, not with the component. On the Licenses
  // step there are no section labels, so there are no heading stops — and
  // the walker above would have said so if it were counting something else.
  await lock.setup('123456');
  await render();
  await press('settings-category-about');
  expect(headings()).toEqual([]);

  await press('settings-licenses');
  expect(headings()).toEqual([]);
});
