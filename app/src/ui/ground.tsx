import React, { createContext, useContext } from 'react';

/**
 * Which ground a screen stands on: the page's own ground (`paperGround`), or
 * the grouped ground (`groupedGround`) whose cells are layers (`paperLayer`).
 * A field, a card or a header reads it so that it stands off whichever
 * ground is behind it. A context and nothing else: it carries no theme, no
 * style and no state.
 */
export type Ground = 'page' | 'grouped';

const GroundContext = createContext<Ground>('page');

/** Tells everything inside it which ground it stands on. The nearest
 * provider wins. */
export function GroundProvider({
  ground,
  children,
}: {
  ground: Ground;
  children: React.ReactNode;
}): React.JSX.Element {
  return <GroundContext.Provider value={ground}>{children}</GroundContext.Provider>;
}

/** The ground of the nearest provider above, or `'page'` when there is none. */
export function useGround(): Ground {
  return useContext(GroundContext);
}
