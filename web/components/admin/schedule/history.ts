// The week being edited and the edits that led to it: what undo and redo walk.
// Pure, so it is tested without a browser (history.test.ts).
//
// A step holds the week on its other side and the edit's name, so the button and
// the toast can say what is being taken back.

import type { Schedule } from './lib';
import { diffCells } from './lib';

export interface WeekStep {
  week: Schedule;
  label: string;
}

export interface WeekHistory {
  week: Schedule;
  /** Oldest first. */
  past: WeekStep[];
  /** Next redo first. */
  future: WeekStep[];
}

const HISTORY_MAX = 50;

export function startHistory(week: Schedule): WeekHistory {
  return { week, past: [], future: [] };
}

/** An edit. One that changes no hour is not a step: undoing it would look broken. */
export function commitWeek(state: WeekHistory, next: Schedule, label: string): WeekHistory {
  if (diffCells(state.week, next) === 0) return state;
  return {
    week: next,
    past: [...state.past, { week: state.week, label }].slice(-HISTORY_MAX),
    future: [],
  };
}

export function undoWeek(state: WeekHistory): WeekHistory {
  const step = state.past.at(-1);
  if (!step) return state;
  return {
    week: step.week,
    past: state.past.slice(0, -1),
    future: [{ week: state.week, label: step.label }, ...state.future],
  };
}

export function redoWeek(state: WeekHistory): WeekHistory {
  const [step, ...rest] = state.future;
  if (!step) return state;
  return {
    week: step.week,
    past: [...state.past, { week: state.week, label: step.label }],
    future: rest,
  };
}

/** The server took `sent` and stored `stored`. The history survives, so a saved edit
 *  can still be undone (and saved again). An edit made while the save was in flight
 *  stays on screen, unsaved, rather than being replaced by the answer. */
export function savedWeek(state: WeekHistory, sent: Schedule, stored: Schedule): WeekHistory {
  return state.week === sent ? { ...state, week: stored } : state;
}
