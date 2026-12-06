/**
 * Every on/off switch in the app is the same switch: one function gives its
 * colours (`switchColours` in ui/recipes), drawn as each platform draws its
 * own switch, tinted with the accent. The track is the accent when on, the
 * knob is light in every state, and the off track is quiet: iOS's own pale
 * fill, Android's own line.
 *
 * Proven three ways: the function's values in both modes, both colour
 * themes and on both platforms; every `<Switch` in the app reads its three
 * colour props from that function (a source walk, so a seventh switch that
 * paints its own colours fails here); and the settings switch row draws
 * exactly those props.
 */

export {};

import React from 'react';
import { Platform, Switch } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ThemeProvider, themeTokens } from '../src/theme';
import { SwitchRow } from '../src/ui/ChoiceRow';
import { switchColours } from '../src/ui/recipes';

const { readFileSync, readdirSync, statSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
  readdirSync: (path: string) => string[];
  statSync: (path: string) => { isDirectory: () => boolean };
};
const { join } = require('path') as { join: (...parts: string[]) => string };
const ts = require('typescript') as any;
declare const __dirname: string;

const APP_ROOT = join(__dirname, '..');

const PALETTES = [
  ['light', 'blue'],
  ['dark', 'blue'],
  ['light', 'green'],
  ['dark', 'green'],
] as const;

describe.each(PALETTES)('switchColours in %s %s', (mode, look) => {
  const t = themeTokens(mode, look);

  test.each(['ios', 'android'] as const)('on %s: the accent when on, a light knob, a quiet off track', os => {
    const restore = jest.replaceProperty(Platform, 'OS', os);
    try {
      expect(switchColours(t)).toEqual({
        trackColor: {
          false: os === 'android' ? t.color.lineStrong : t.color.paperInset,
          true: t.color.pine,
        },
        thumbColor: t.color.mediaInk,
        ios_backgroundColor: t.color.paperInset,
      });
      // The two states are two colours, and the knob is not the on track.
      const c = switchColours(t);
      expect(c.trackColor.false).not.toBe(c.trackColor.true);
      expect(c.thumbColor).not.toBe(c.trackColor.true);
    } finally {
      restore.restore();
    }
  });

  test('the settings switch row draws exactly those props', () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        <ThemeProvider mode={mode} look={look}>
          <SwitchRow label="Read receipts" value={false} onChange={() => {}} testIDPrefix="probe" />
        </ThemeProvider>,
      );
    });
    const drawn = tree.root.findByType(Switch).props;
    expect({
      trackColor: drawn.trackColor,
      thumbColor: drawn.thumbColor,
      ios_backgroundColor: drawn.ios_backgroundColor,
    }).toEqual(switchColours(t));
    ReactTestRenderer.act(() => tree.unmount());
  });
});

/** Every production source file: app/src recursively, plus App.tsx. */
function productionFiles(): string[] {
  const out: string[] = [join(APP_ROOT, 'App.tsx')];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name)) out.push(full);
    }
  };
  walk(join(APP_ROOT, 'src'));
  return out;
}

/** Each `<Switch` in `source`, with the source text of its three colour props. */
function switchesIn(file: string, source: string): { line: number; props: Record<string, string> }[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { line: number; props: Record<string, string> }[] = [];
  const visit = (node: any) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === 'Switch'
    ) {
      const props: Record<string, string> = {};
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || !attr.initializer) continue;
        const name = attr.name.getText(sf);
        const expr = ts.isJsxExpression(attr.initializer)
          ? attr.initializer.expression
          : attr.initializer;
        if (name === 'trackColor' && expr && ts.isObjectLiteralExpression(expr)) {
          for (const p of expr.properties) {
            if (ts.isPropertyAssignment(p)) {
              props[`trackColor.${p.name.getText(sf)}`] = p.initializer.getText(sf);
            }
          }
        } else if (name === 'thumbColor' || name === 'ios_backgroundColor') {
          props[name] = expr ? expr.getText(sf) : '';
        }
      }
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      found.push({ line: line + 1, props });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const FROM_THE_FUNCTION = {
  'trackColor.false': 'switchColours(t).trackColor.false',
  'trackColor.true': 'switchColours(t).trackColor.true',
  thumbColor: 'switchColours(t).thumbColor',
  ios_backgroundColor: 'switchColours(t).ios_backgroundColor',
};

test('every <Switch in the app reads its three colour props from switchColours', () => {
  const all = productionFiles().flatMap(file =>
    switchesIn(file, readFileSync(file, 'utf8')).map(s => ({
      where: `${file.replace(APP_ROOT, 'app')}:${s.line}`,
      props: s.props,
    })),
  );
  // The settings switch row and the five on the email, phone and username
  // screens.
  expect(all.length).toBeGreaterThanOrEqual(6);
  const own = all
    .filter(s => JSON.stringify(s.props) !== JSON.stringify(FROM_THE_FUNCTION))
    .map(s => `${s.where} ${JSON.stringify(s.props)}`);
  expect(own).toEqual([]);
});

test('the source walk reports a switch that paints its own colours', () => {
  const planted = [
    'export const S = () => (',
    '  <Switch',
    '    value={on}',
    '    trackColor={{ false: t.color.inkMuted, true: t.color.pine }}',
    '    thumbColor={t.color.paperGround}',
    '    ios_backgroundColor={t.color.inkMuted}',
    '  />',
    ');',
  ].join('\n');
  const [one] = switchesIn('planted.tsx', planted);
  expect(one!.props).not.toEqual(FROM_THE_FUNCTION);
  expect(one!.props['trackColor.false']).toBe('t.color.inkMuted');
});
