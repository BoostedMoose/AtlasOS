// Which item the attention list should show (a notification or a toast leads to one), and what the kinds are called.
import { create } from 'zustand';
import { openPanel } from './actions.ts';

export const KIND_LABEL: Record<string, string> = {
  permission: 'Approval', question: 'Question', review: 'Review', suggestion: 'Suggestion', proposal: 'Proposal', decision: 'Decision', reminder: 'Reminder', notice: 'Notice',
};

interface Linked {
  id: string | null;
  /** when it was followed: following the same link again scrolls again */
  at: number;
}

export const useLinked = create<Linked>(() => ({ id: null, at: 0 }));

/** Open the list; with an id, scroll to that item and mark it. */
export function openAttention(id: string | null = null) {
  useLinked.setState({ id, at: Date.now() });
  openPanel('attention');
}
