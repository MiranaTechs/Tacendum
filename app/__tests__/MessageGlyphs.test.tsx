import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { Path } from 'react-native-svg';
import {
  CameraGlyph,
  CloseGlyph,
  DocumentGlyph,
  LocationGlyph,
  MicGlyph,
  PauseGlyph,
  PhotoGlyph,
  PlayGlyph,
} from '../src/ui/AttachGlyph';
import { ionicons, type IconName } from '../src/ui/ionicons';
import { themeTokens } from '../src/theme';

const drawings = [
  [PhotoGlyph, 'image-outline'],
  [CameraGlyph, 'camera-outline'],
  [DocumentGlyph, 'document-text-outline'],
  [LocationGlyph, 'location-outline'],
  [MicGlyph, 'mic-outline'],
  [PlayGlyph, 'play'],
  [PauseGlyph, 'pause'],
  [CloseGlyph, 'close'],
] satisfies ReadonlyArray<readonly [typeof PhotoGlyph, IconName]>;

test.each(drawings)('%p draws %s without a text character', (Glyph, name) => {
  const color = themeTokens().color.inkStrong;
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<Glyph color={color} />);
  });
  const path = tree.root.findByType(Path);
  expect(path.props.d).toBe(ionicons[name]);
  expect(path.props.fill).toBe(color);
  expect(tree.root.findAllByType(Text)).toHaveLength(0);
});
