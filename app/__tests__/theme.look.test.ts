import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { ThemeProvider, themeTokens, useTheme, type Look, type Theme } from '../src/theme';

type Mode = Theme['scheme'];

function renderedTheme(mode?: Mode, look?: Look): Theme {
  let value!: Theme;
  function ReadTheme() {
    value = useTheme();
    return null;
  }

  const child = React.createElement(ReadTheme);
  const element = mode === undefined
    ? child
    : React.createElement(ThemeProvider, { mode, look, children: child });
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => { tree = ReactTestRenderer.create(element); });
  ReactTestRenderer.act(() => tree.unmount());
  return value;
}

const CASES = [
  { look: 'blue', mode: 'light' },
  { look: 'blue', mode: 'dark' },
  { look: 'green', mode: 'light' },
  { look: 'green', mode: 'dark' },
] as const;

test('without a provider the theme is blue light', () => {
  expect(renderedTheme()).toBe(themeTokens('light', 'blue'));
  expect(themeTokens()).toBe(themeTokens('light', 'blue'));
});

test.each(['light', 'dark'] as const)('%s defaults to blue with or without an explicit look', mode => {
  expect(themeTokens(mode)).toBe(themeTokens(mode, 'blue'));
  expect(renderedTheme(mode)).toBe(themeTokens(mode, 'blue'));
});

test('each theme and mode has its own accent', () => {
  const accents = CASES.map(({ look, mode }) => themeTokens(mode, look).color.pine);
  expect(new Set(accents).size).toBe(CASES.length);
});

test.each(CASES)('$look $mode exposes its tokens through the provider', ({ look, mode }) => {
  const expected = themeTokens(mode, look);
  expect(expected.scheme).toBe(mode);
  expect(renderedTheme(mode, look)).toBe(expected);
  if (look === 'green') {
    expect(expected.color.pine).not.toBe(themeTokens(mode, 'blue').color.pine);
  }
});

test.each(CASES)('$look $mode shares the same scale and ordered colour keys', ({ look, mode }) => {
  const base = themeTokens();
  const current = themeTokens(mode, look);
  for (const key of ['type', 'space', 'radius', 'layout', 'motion'] as const) {
    expect(current[key]).toBe(base[key]);
  }
  expect(Object.keys(current.color)).toEqual(Object.keys(base.color));
});
