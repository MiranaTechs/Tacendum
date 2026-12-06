import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import {
  lookChoice,
  setLookChoice,
  subscribeLook,
  type LookChoice,
} from '../appearance';
import { ChoiceRow, type ChoiceOption } from './ChoiceRow';

/** The words of the colour theme's row. */
export const LOOK_COPY: {
  label: string;
  options: readonly ChoiceOption<LookChoice>[];
} = {
  label: 'Color',
  options: [
    { label: 'Blue', value: 'blue' },
    { label: 'Green', value: 'green' },
  ],
};

/**
 * The colour theme's row in Settings › Appearance, under the choice of
 * light, dark or the phone's setting and drawn as that row is (`ChoiceRow`:
 * the same chips, the same selected state for the eye and for a screen
 * reader). Choosing applies at once, through the app's subscription to the
 * choice, and is stored on the device (appearance.ts).
 *
 * The row follows the choice while it is on screen, so it cannot show one
 * colour while the app draws another.
 *
 * TestIDs: `settings-look` on the row, `settings-look-blue` and
 * `settings-look-green` on the chips.
 */
export function LookChoiceRow({ first = true }: { first?: boolean }) {
  const [look, setLook] = useState(lookChoice);
  useEffect(() => subscribeLook(setLook), []);
  return (
    <View testID="settings-look">
      <ChoiceRow
        label={LOOK_COPY.label}
        options={LOOK_COPY.options}
        value={look}
        onChange={setLookChoice}
        testIDPrefix="settings-look"
        first={first}
      />
    </View>
  );
}
