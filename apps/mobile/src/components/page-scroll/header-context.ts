import React from 'react';

/** True while the sticky header is showing its compact variant. */
export const PageHeaderCollapsedContext = React.createContext(false);

/** Register the title's layout offset so the two header variants can cross-fade. */
export const PageHeaderTitleLayoutContext = React.createContext<((top: number) => void) | null>(null);
