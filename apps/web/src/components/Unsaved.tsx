// Unsaved changes: one guard for the whole app. Every edit form reports
// whether it differs from what it opened with. Leaving the page (another
// screen, another tab, reload, closing the browser) asks first while any form
// on screen has changes. Inside a page, whatever closes a form (collapsing a
// row, switching the open item, closing a panel) asks through a scope that
// covers just the forms it would close.

import { useBlocker } from '@tanstack/react-router';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { DirtyRegistry, snapshot } from '../unsaved-registry';

interface Guard {
  registry: DirtyRegistry;
  /** Ask whether to throw away unsaved changes. Resolves true to discard. */
  ask: () => Promise<boolean>;
  /** Run a navigation that should not ask, such as moving on after a save. */
  bypass: <T>(fn: () => Promise<T> | T) => Promise<T>;
}

const GuardContext = createContext<Guard | null>(null);

function useGuard(): Guard {
  const g = useContext(GuardContext);
  if (!g) throw new Error('UnsavedChangesProvider is missing');
  return g;
}

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const [registry] = useState(() => new DirtyRegistry());
  const [pending, setPending] = useState<((discard: boolean) => void) | null>(null);
  const bypassing = useRef(0);

  const ask = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        setPending(() => (discard: boolean) => {
          setPending(null);
          resolve(discard);
        });
      }),
    [],
  );

  const bypass = useCallback(async <T,>(fn: () => Promise<T> | T) => {
    bypassing.current++;
    try {
      return await fn();
    } finally {
      // A navigation started inside fn may reach the blocker a few ticks
      // later; let those ticks run before asking again.
      setTimeout(() => bypassing.current--, 0);
    }
  }, []);

  useBlocker({
    shouldBlockFn: async () => {
      if (bypassing.current || !registry.hasChanges) return false;
      return !(await ask());
    },
    enableBeforeUnload: () => !bypassing.current && registry.hasChanges,
  });

  const value = useMemo(() => ({ registry, ask, bypass }), [registry, ask, bypass]);
  return (
    <GuardContext.Provider value={value}>
      {children}
      {pending && <DiscardDialog onAnswer={pending} />}
    </GuardContext.Provider>
  );
}

function DiscardDialog({ onAnswer }: { onAnswer: (discard: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="confirm-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onAnswer(false);
      }}
    >
      <h2 id={titleId}>Discard unsaved changes?</h2>
      <p>You have changes on this screen that are not saved. If you continue, they will be lost.</p>
      <div className="action-bar">
        <button type="button" className="btn primary small" autoFocus onClick={() => onAnswer(false)}>
          Keep editing
        </button>
        <button type="button" className="btn small discard" onClick={() => onAnswer(true)}>
          Discard changes
        </button>
      </div>
    </dialog>
  );
}

/**
 * Report an edit form's values. The form counts as changed while `values`
 * differ from `baseline` (by default, the values it first rendered with).
 * Pass a baseline built from the saved record so the form turns clean again
 * once a save comes back. `markSaved` re-baselines a form that stays open
 * after saving.
 */
export function useUnsavedChanges(values: unknown, opts: { baseline?: unknown; enabled?: boolean } = {}) {
  const { registry } = useGuard();
  const scope = useContext(ScopeContext) ?? registry;
  const id = useId();
  const current = snapshot(values);
  const [first, setFirst] = useState(current);
  const base = opts.baseline === undefined ? first : snapshot(opts.baseline);
  const dirty = opts.enabled !== false && current !== base;

  useEffect(() => {
    scope.set(id, dirty);
    return () => scope.set(id, false);
  }, [scope, id, dirty]);

  const markSaved = useCallback(() => setFirst(current), [current]);
  return { dirty, markSaved };
}

const ScopeContext = createContext<DirtyRegistry | null>(null);

/**
 * A part of the page whose forms close together, such as one expandable row.
 * Wrap them in `<UnsavedScope scope={scope}>` and route whatever closes them
 * through `guard`, which asks first when one of those forms has changes.
 */
export function useDiscardGuard() {
  const { registry, ask } = useGuard();
  const parent = useContext(ScopeContext) ?? registry;
  const [scope] = useState(() => new DirtyRegistry(parent));
  useEffect(() => {
    scope.attach();
    return () => scope.detach();
  }, [scope]);
  const guard = useCallback(
    async (fn: () => void) => {
      if (!scope.hasChanges || (await ask())) fn();
    },
    [scope, ask],
  );
  return { scope, guard };
}

export function UnsavedScope({ scope, children }: { scope: DirtyRegistry; children: ReactNode }) {
  return <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>;
}

/** Navigate without asking, for moving on once a form has saved. */
export function useLeaveWithoutAsking() {
  return useGuard().bypass;
}

/** A quiet marker beside a form's Save button while it has changes. */
export function UnsavedNote({ dirty }: { dirty: boolean }) {
  return dirty ? (
    <span className="unsaved-note" role="status">
      Unsaved changes
    </span>
  ) : null;
}
