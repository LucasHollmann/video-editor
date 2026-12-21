import { useCallback, useMemo, useReducer } from "react";

// A generic undo/redo wrapper around a plain reducer. Three kinds of actions:
//  - "reset" actions (new project / loaded project) wipe past and future.
//  - "transient" actions (selection, playhead) update the present but never
//    enter history, so scrubbing or clicking around doesn't cost undo steps.
//  - "continuous" actions (dragging a clip, typing in a number field) are
//    coalesced: repeated actions sharing the same key within a short window
//    collapse into a single undo step instead of one per pixel/keystroke.
// Everything else is a discrete action: exactly one undo step each.
export interface HistoryOptions<A extends { type: string }> {
  resetTypes: ReadonlySet<string>;
  transientTypes: ReadonlySet<string>;
  continuousTypes: ReadonlySet<string>;
  continuousKey: (action: A) => string;
  maxEntries?: number;
  coalesceWindowMs?: number;
}

export interface HistoryState<S> {
  past: S[];
  present: S;
  future: S[];
  lastKey: string | null;
  lastTime: number;
}

type WrappedAction<A> = A | { type: "@@HISTORY_UNDO" } | { type: "@@HISTORY_REDO" };

// Exported (alongside the hook) so the coalescing/undo/redo/reset state machine
// can be exercised directly in a unit test, without mounting a React component.
export function makeHistoryReducer<S, A extends { type: string }>(
  baseReducer: (state: S, action: A) => S,
  opts: Required<HistoryOptions<A>>,
) {
  return function historyReducer(state: HistoryState<S>, action: WrappedAction<A>): HistoryState<S> {
    if (action.type === "@@HISTORY_UNDO") {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      return {
        past: state.past.slice(0, -1),
        present: previous,
        future: [state.present, ...state.future],
        lastKey: null,
        lastTime: 0,
      };
    }
    if (action.type === "@@HISTORY_REDO") {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      return {
        past: [...state.past, state.present],
        present: next,
        future: state.future.slice(1),
        lastKey: null,
        lastTime: 0,
      };
    }

    const a = action as A;
    const nextPresent = baseReducer(state.present, a);
    if (nextPresent === state.present) return state;

    if (opts.resetTypes.has(a.type)) {
      return { past: [], present: nextPresent, future: [], lastKey: null, lastTime: 0 };
    }
    if (opts.transientTypes.has(a.type)) {
      return { ...state, present: nextPresent };
    }

    const now = Date.now();
    if (opts.continuousTypes.has(a.type)) {
      const key = opts.continuousKey(a);
      if (state.lastKey === key && now - state.lastTime < opts.coalesceWindowMs) {
        return { ...state, present: nextPresent, lastTime: now };
      }
      const past = [...state.past, state.present].slice(-opts.maxEntries);
      return { past, present: nextPresent, future: [], lastKey: key, lastTime: now };
    }

    const past = [...state.past, state.present].slice(-opts.maxEntries);
    return { past, present: nextPresent, future: [], lastKey: null, lastTime: now };
  };
}

export function useHistoryReducer<S, A extends { type: string }>(
  baseReducer: (state: S, action: A) => S,
  initialState: S,
  options: HistoryOptions<A>,
) {
  const resolved: Required<HistoryOptions<A>> = {
    maxEntries: 100,
    coalesceWindowMs: 600,
    ...options,
  };
  const historyReducer = useMemo(() => makeHistoryReducer(baseReducer, resolved), []);

  const [wrapped, rawDispatch] = useReducer(historyReducer, {
    past: [],
    present: initialState,
    future: [],
    lastKey: null,
    lastTime: 0,
  });

  const dispatch = useCallback((action: A) => rawDispatch(action), []);
  const undo = useCallback(() => rawDispatch({ type: "@@HISTORY_UNDO" }), []);
  const redo = useCallback(() => rawDispatch({ type: "@@HISTORY_REDO" }), []);

  return {
    state: wrapped.present,
    dispatch,
    undo,
    redo,
    canUndo: wrapped.past.length > 0,
    canRedo: wrapped.future.length > 0,
  };
}
