import { DEVICE_NOUN } from './deviceNoun';

/**
 * The words of the AI tag: the mark on messages an AI agent sent and on room
 * members that took part as one, kept so old conversations still say what
 * spoke. Display only. Nothing is sent, refused or hidden because of it.
 *
 * Neutral on purpose: the tag names what spoke, never whose it was, because
 * the signals behind it (a recorded machine, the room's member list, the
 * marker a message carried) do not all say who runs the agent.
 */
export const AGENT_TAG = {
  /** The compact tag beside a message's sender. Words, not colour. */
  badge: 'AI',
  /** The tag beside a room member's name. */
  rosterBadge: 'AI agent',
  /** What VoiceOver hears after the speaker's or member's name. */
  spokenClause: 'AI agent',
  /**
   * Behind the conversation's ⓘ, shown only when a message here wears it.
   * It says exactly what puts the tag on a message (thread/items.ts
   * `aiSenderOf`): an incoming message that carried the AI label, or a
   * sender this device recorded as one of the user's machines. Nothing else
   * does: a sharing grant, a linked device's machine list or a room's member
   * class changes how the account is treated, never a message's tag. Any
   * sender can set the label, so it is no proof of who wrote the message.
   */
  info: `The AI tag shows on a message that arrived with an AI label, or that came from an account this ${DEVICE_NOUN} recorded as one of your machines. Any sender can add that label, so it doesn’t prove who wrote a message. Tacendum no longer works with AI agents; these messages stay as history.`,
  /** Behind the room's roster ⓘ, shown only when a member wears it. "The
   * account" because the one that runs the room can be a person or a
   * machine account; either way only it can remove a member. */
  rosterInfo:
    'The AI agent tag marks a member that took part as an AI agent. Tacendum no longer works with AI agents. The account that runs the room can remove it.',
} as const;
