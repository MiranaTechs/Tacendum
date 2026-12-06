/**
 * VaultSection in isolation:
 *
 *  - a messaging notification — any of them, for any Room — used
 *    to re-read the whole thread and `parseEnvelope` EVERY outbound row, on
 *    every notification. The section now parses only rows that announce
 *    themselves as vault envelopes, and coalesces a burst into one read.
 *  - a revealed value stayed revealed until the person left the
 *    Room — across backgrounding, so it was on glass the instant the app came
 *    back, and indefinitely. It now re-masks after its reveal window and the
 *    moment the app leaves the foreground.
 *
 * The db and messaging seams are spied rather than driven through the fake
 * op-sqlite (PeerProfile.vault.test.tsx does that): the assertions here are
 * about WHAT the section reads and WHEN, which is a call ledger's job. */
import React from 'react';
import ReactTestRenderer, { type ReactTestInstance } from 'react-test-renderer';
import { AppState, StyleSheet, Text } from 'react-native';
import * as db from '../src/db';
import * as envelope from '../src/envelope';
import { messaging } from '../src/messaging';
import { ThemeProvider, themeTokens } from '../src/theme';
import { Icon } from '../src/ui/Icon';
import { OutlineButton, PrimaryButton } from '../src/ui/primitives';
import { field, groupedCell, groupedHeading } from '../src/ui/recipes';
import { VaultSection } from '../src/ui/VaultSection';
import {
  MASKED_VALUE,
  VAULT,
  VAULT_RELOAD_DEBOUNCE_MS,
  VAULT_REVEAL_MS,
  vaultStatusTone,
} from '../src/vault';

const T0 = 1_756_000_000_000;
const ME_ID = '01AAAAZ3NDEKTSV4RRFFQ69G5F';
const PEER = '01BBBBZ3NDEKTSV4RRFFQ69G5F';
const ITEM = '01WFXZ3NDEKTSV4RRFFQ69G5AB';
/** Distinctive enough that a substring search for it cannot be a false hit. */
const SECRET = 'HUNTER2-MY-DOOR-CODE-9184';

const item: db.VaultItemRow = {
  peerId: PEER,
  id: ITEM,
  writerId: ME_ID,
  seq: 1,
  ackSeq: 0,
  title: 'Wi-Fi',
  body: SECRET,
  updatedAt: T0,
  deleted: 0,
  contested: false,
};

function row(over: Partial<db.MessageRow>): db.MessageRow {
  return {
    msgId: '01WFXZ3NDEKTSV4RRFFQ69G500',
    peerId: PEER,
    direction: 'out',
    body: 'hello',
    ts: T0,
    status: 'sent',
    ...over,
  };
}

let listeners: Array<() => void> = [];
let appStateListeners: Array<(next: string) => void> = [];
let listVaultItems: jest.SpyInstance;
let listMessages: jest.SpyInstance;
let parse: jest.SpyInstance;

beforeEach(() => {
  listeners = [];
  appStateListeners = [];
  listVaultItems = jest.spyOn(db, 'listVaultItems').mockResolvedValue([item]);
  jest.spyOn(db, 'listVaultContenders').mockResolvedValue([]);
  listMessages = jest.spyOn(db, 'listMessages').mockResolvedValue([]);
  parse = jest.spyOn(envelope, 'parseEnvelope');
  jest.spyOn(messaging, 'subscribe').mockImplementation(listener => {
    listeners.push(listener);
    return () => {
      listeners = listeners.filter(l => l !== listener);
    };
  });
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(((_type: string, fn: (next: string) => void) => {
      appStateListeners.push(fn);
      return { remove: jest.fn() };
    }) as unknown as typeof AppState.addEventListener);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <VaultSection peerId={PEER} meUserId={ME_ID} who="Sam" blockedAt={null} />,
    );
  });
  return tree;
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.root.findByProps({ testID }).props.onPress();
  });
}

function valueText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root.findByProps({ testID: `peer-vault-value-${ITEM}` }).props
    .children as string;
}

test.each(['save', 'remove'] as const)(
  'vault %s dispatches once and Cancel cannot close the pending form',
  async action => {
    const tree = await render();
    const saving = action === 'save';
    await press(tree, saving ? 'peer-vault-add' : `peer-vault-remove-${ITEM}`);
    const control = (id: string) => tree.root.findByProps({ testID: id });
    if (saving) {
      await ReactTestRenderer.act(async () => {
        control('peer-vault-name-input').props.onChangeText('Wi-Fi');
        control('peer-vault-value-input').props.onChangeText(SECRET);
      });
    }

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const mutation = saving
      ? jest.spyOn(messaging, 'saveVaultItem').mockImplementation(async () => {
        await held;
        return ITEM;
      })
      : jest.spyOn(messaging, 'deleteVaultItem').mockReturnValue(held);
    const confirmId = saving ? 'peer-vault-save' : `peer-vault-remove-confirm-${ITEM}`;
    const cancelId = saving ? 'peer-vault-cancel' : `peer-vault-remove-cancel-${ITEM}`;
    const confirm = control(confirmId).props.onPress;
    const cancel = control(cancelId).props.onPress;
    await ReactTestRenderer.act(async () => {
      confirm();
      confirm();
      cancel();
    });

    const disabledWhilePending = tree.root.findAll(
      n => n.props.testID === cancelId && n.props.accessibilityRole === 'button',
    )[0]?.props.accessibilityState.disabled;
    await ReactTestRenderer.act(async () => { release(); });

    expect(mutation).toHaveBeenCalledTimes(1);
    expect(disabledWhilePending).toBe(true);
    expect(tree.root.findAllByProps({ testID: confirmId })).toHaveLength(0);
    ReactTestRenderer.act(() => tree.unmount());
  },
);

describe('the undelivered-item read', () => {
  it('parses only the outbound rows that announce a vault envelope', async () => {
    const vaultBody = `{"tcm":"vault","op":"set","id":"${ITEM}"}`;
    listMessages.mockResolvedValue([
      row({ msgId: 'a', body: 'hello' }),
      row({ msgId: 'b', body: '{"tcm":"image","key":"x"}' }),
      row({ msgId: 'c', direction: 'in', body: vaultBody }),
      row({ msgId: 'd', body: ' {"tcm":"vault"' }),
      row({ msgId: 'e', body: vaultBody, status: 'error' }),
    ]);
    await render();
    expect(parse).toHaveBeenCalledTimes(1);
    expect(parse).toHaveBeenCalledWith(vaultBody);
  });

  it('coalesces a burst of messaging notifications into one re-read', async () => {
    jest.useFakeTimers({ now: T0 });
    await render();
    expect(listVaultItems).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      for (let i = 0; i < 5; i += 1) for (const listener of listeners) listener();
    });
    // Nothing yet: the burst is still coalescing.
    expect(listVaultItems).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(VAULT_RELOAD_DEBOUNCE_MS);
    });
    expect(listVaultItems).toHaveBeenCalledTimes(2);
  });
});

describe('a revealed value does not stay revealed', () => {
  it('re-masks when its reveal window closes', async () => {
    jest.useFakeTimers({ now: T0 });
    const tree = await render();
    expect(valueText(tree)).toBe(MASKED_VALUE);

    await press(tree, `peer-vault-reveal-${ITEM}`);
    expect(valueText(tree)).toBe(SECRET);

    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(VAULT_REVEAL_MS - 1);
    });
    expect(valueText(tree)).toBe(SECRET);

    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(valueText(tree)).toBe(MASKED_VALUE);
    expect(JSON.stringify(tree.toJSON())).not.toContain(SECRET);
  });

  it('re-masks the moment the app leaves the foreground', async () => {
    const tree = await render();
    await press(tree, `peer-vault-reveal-${ITEM}`);
    expect(valueText(tree)).toBe(SECRET);

    await ReactTestRenderer.act(async () => {
      for (const listener of appStateListeners) listener('inactive');
    });
    expect(valueText(tree)).toBe(MASKED_VALUE);
    expect(JSON.stringify(tree.toJSON())).not.toContain(SECRET);
  });

  it('hiding by hand cancels the window, and a fresh reveal gets a fresh one', async () => {
    jest.useFakeTimers({ now: T0 });
    const tree = await render();
    await press(tree, `peer-vault-reveal-${ITEM}`);
    await press(tree, `peer-vault-reveal-${ITEM}`);
    expect(valueText(tree)).toBe(MASKED_VALUE);

    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(VAULT_REVEAL_MS / 2);
    });
    await press(tree, `peer-vault-reveal-${ITEM}`);
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(VAULT_REVEAL_MS - 1);
    });
    expect(valueText(tree)).toBe(SECRET);
  });

  it('the reveal action says how long the value stays on glass', () => {
    expect(VAULT.show).toBe(`Show for ${VAULT_REVEAL_MS / 1000} s`);
  });
});

describe('the vault, drawn as a group of the profile', () => {
  const theme = themeTokens();

  function flat(node: ReactTestInstance): Record<string, unknown> {
    return (StyleSheet.flatten(node.props.style) ?? {}) as Record<string, unknown>;
  }

  function host(
    tree: ReactTestRenderer.ReactTestRenderer,
    id: string,
  ): ReactTestInstance {
    return tree.root.findAll(
      n => n.props.testID === id && typeof n.type === 'string',
    )[0]!;
  }

  function pressableOf(
    tree: ReactTestRenderer.ReactTestRenderer,
    id: string,
  ): ReactTestInstance {
    return tree.root.findAll(
      n => n.props.testID === id && typeof n.props.style === 'function',
    )[0]!;
  }

  function textNode(
    tree: ReactTestRenderer.ReactTestRenderer,
    words: string,
  ): ReactTestInstance {
    return tree.root.find(n => n.type === Text && n.props.children === words);
  }

  function isCell(node: ReactTestInstance): boolean {
    const cell = groupedCell(theme);
    return (
      typeof node.type === 'string' &&
      flat(node).backgroundColor === cell.backgroundColor &&
      flat(node).borderRadius === cell.borderRadius
    );
  }

  function enclosing(node: ReactTestInstance): ReactTestInstance | null {
    for (let at = node.parent; at; at = at.parent) if (isCell(at)) return at;
    return null;
  }

  it('its heading is the shared heading recipe, and its state is said in the secondary role in the tone’s ink', async () => {
    const tree = await render();
    const heading = textNode(tree, VAULT.title);
    expect(heading.props.accessibilityRole).toBe('header');
    expect(flat(heading).fontSize).toBe(groupedHeading(theme).fontSize);
    expect(flat(heading).color).toBe(groupedHeading(theme).color);
    const status = host(tree, 'peer-vault-status');
    expect(flat(status).fontSize).toBe(theme.type.secondary.fontSize);
    expect(flat(status).color).toBe(theme.color[vaultStatusTone(1).ink]);
    await ReactTestRenderer.act(() => tree.unmount());
  });

  it('each item is a row of one grouped cell: its name in the body role, the hidden value in the secondary role and muted ink, Remove a text action in danger', async () => {
    const tree = await render();
    expect(enclosing(host(tree, `peer-vault-item-${ITEM}`))).not.toBeNull();
    const name = host(tree, `peer-vault-name-${ITEM}`);
    expect(flat(name).fontSize).toBe(theme.type.body.fontSize);
    const value = host(tree, `peer-vault-value-${ITEM}`);
    expect(flat(value).fontSize).toBe(theme.type.secondary.fontSize);
    expect(flat(value).color).toBe(theme.color.inkMuted);

    const remove = pressableOf(tree, `peer-vault-remove-${ITEM}`);
    const removeWords = StyleSheet.flatten(remove.findByType(Text).props.style);
    expect(removeWords.color).toBe(theme.color.danger);
    expect(removeWords.fontSize).toBe(theme.type.buttonCompact.fontSize);
    expect(remove.findByType(Text).props.maxFontSizeMultiplier).toBe(1.6);
    const show = pressableOf(tree, `peer-vault-reveal-${ITEM}`);
    expect(StyleSheet.flatten(show.findByType(Text).props.style).color).toBe(
      theme.color.pine,
    );
    await ReactTestRenderer.act(() => tree.unmount());
  });

  it('Add is an action row at the end of the items’ cell: the pale disc and its glyph, the label strong in the accent', async () => {
    const tree = await render();
    const add = pressableOf(tree, 'peer-vault-add');
    expect(
      StyleSheet.flatten(add.props.style({ pressed: false })).minHeight,
    ).toBe(theme.layout.rowHeight);
    const glyph = add.findByType(Icon);
    expect(glyph.props.name).toBe('add-outline');
    expect(glyph.props.size).toBe(theme.layout.icon.action);
    expect(glyph.props.color).toBe(theme.color.onAccentTint);
    const label = StyleSheet.flatten(add.findByType(Text).props.style);
    expect(label.fontWeight).toBe(theme.type.bodyStrong.fontWeight);
    expect(label.color).toBe(theme.color.pine);
    expect(enclosing(host(tree, 'peer-vault-add'))).toBe(
      enclosing(host(tree, `peer-vault-item-${ITEM}`)),
    );
    await ReactTestRenderer.act(() => tree.unmount());
  });

  it.each([
    ['light', 'blue'],
    ['dark', 'blue'],
    ['light', 'green'],
    ['dark', 'green'],
  ] as const)('the value keeps its top inset on focus in %s %s', async (mode, look) => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ThemeProvider mode={mode} look={look}>
          <VaultSection peerId={PEER} meUserId={ME_ID} who="Sam" blockedAt={null} />
        </ThemeProvider>,
      );
    });
    await press(tree, 'peer-vault-add');
    const id = 'peer-vault-value-input';
    const top = () => {
      const style = StyleSheet.flatten(tree.root.findByProps({ testID: id }).props.style);
      return { inset: style.paddingTop + style.borderWidth, border: style.borderWidth };
    };
    const atRest = top();
    await ReactTestRenderer.act(async () => {
      tree.root.findByProps({ testID: id }).props.onFocus();
    });

    expect(top().border).toBeGreaterThan(atRest.border);
    expect(top().inset).toBeCloseTo(atRest.inset, 8);
    ReactTestRenderer.act(() => tree.unmount());
  });

  it('the editor’s fields are the shared field with their labels above in the secondary role, and Save is outlined, never a second filled button', async () => {
    const tree = await render();
    await press(tree, 'peer-vault-add');
    for (const [id, label] of [
      ['peer-vault-name-input', VAULT.nameLabel],
      ['peer-vault-value-input', VAULT.valueLabel],
    ] as const) {
      const input = () => host(tree, id);
      expect(flat(input()).backgroundColor).toBe(field(theme).backgroundColor);
      expect(flat(input()).borderRadius).toBe(theme.radius.field);
      expect(flat(input()).borderColor).toBe(theme.color.lineInput);
      expect(flat(input()).fontSize).toBe(theme.type.input.fontSize);
      const words = textNode(tree, label);
      expect(flat(words).fontSize).toBe(theme.type.secondary.fontSize);
      expect(flat(words).color).toBe(theme.color.inkMuted);
      await ReactTestRenderer.act(async () => {
        tree.root
          .findAll(n => n.props.testID === id && typeof n.props.onFocus === 'function')[0]!
          .props.onFocus();
      });
      expect(flat(input()).borderColor).toBe(theme.color.pine);
    }
    expect(tree.root.findAllByType(PrimaryButton)).toHaveLength(0);
    expect(
      tree.root.findAllByType(OutlineButton).map(b => b.props.label),
    ).toContain(VAULT.save);
    await ReactTestRenderer.act(() => tree.unmount());
  });

  it('a field the save refused is outlined in danger beside its words', async () => {
    jest.spyOn(messaging, 'saveVaultItem').mockRejectedValue(
      Object.assign(new Error('refused'), {
        name: 'VaultItemRefusedError',
        field: 'title',
        reason: 'empty',
        limit: 1,
      }),
    );
    const tree = await render();
    await press(tree, 'peer-vault-add');
    await press(tree, 'peer-vault-save');
    expect(tree.root.findAll(n => n.props.testID === 'peer-vault-name-error').length).toBeGreaterThan(0);
    expect(flat(host(tree, 'peer-vault-name-input')).borderColor).toBe(
      theme.color.danger,
    );
    await ReactTestRenderer.act(() => tree.unmount());
  });

  it('removing asks with the shared outlined button in danger', async () => {
    const tree = await render();
    await press(tree, `peer-vault-remove-${ITEM}`);
    const confirm = tree.root
      .findAllByType(OutlineButton)
      .find(b => b.props.testID === `peer-vault-remove-confirm-${ITEM}`);
    expect(confirm).toBeDefined();
    expect(confirm!.props.tone).toBe('danger');
    await ReactTestRenderer.act(() => tree.unmount());
  });
});
