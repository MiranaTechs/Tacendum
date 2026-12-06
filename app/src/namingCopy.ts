import { DEVICE_NOUN } from './deviceNoun';

/**
 * The naming copy deck — one PURE module for the one-time nudge the chat
 * list's empty state gives an existing nameless account that never answered
 * (a new account names itself, or leaves the name empty, on the set-up
 * screen). The linkingCopy.ts discipline: no api, no db, no react-native
 * beyond the noun token, so device-noun.test.ts can load it per idiom.
 *
 * TERMINOLOGY PIN: the display layer ships as "name". It is a
 * *name*, not a handle — no `@` sigil, no promise of uniqueness, no way to be
 * found by it. The teaching sentence behind the ⓘ says so in plain words, and
 * it stays true after the unique finding label ships: the display name and the unique
 * finding label are separate things, and this deck describes the display
 * name only.
 */
export const NAMING_COPY = {
  title: 'What should people call you?',
  skip: 'Not now',
  /** The ⓘ: where the name goes, and — as load-bearing — where it does not. */
  infoLabel: 'Where this name goes',
  infoLines: [
    `This name is stored on your ${DEVICE_NOUN} and shared, end-to-end encrypted, only with people you chat with. Our server never sees it. It is not unique and nobody can search for it.`,
  ],

  /* ── the one-time nudge (ChatListScreen's empty state) ─────────────── */
  /** What the person looks like today, and that a name stays between them
   * and the people they talk to. The entry is the profile screen, which
   * already knows how to edit a name. */
  nudgeBody:
    'Right now people you chat with see the last characters of your Tacendum ID. A name is friendlier, and it stays between you and them.',
  nudgeAdd: 'Add a name',
} as const;
