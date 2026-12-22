/**
 * "Not being saved": stays on screen (never a modal) while edits are not reaching the library,
 * with Retry and a way to keep the work as a file.
 */

import { useState } from 'react';
import { useObservable } from './observable';
import type { Workbench } from './workbench';

export function SaveNotice({ wb }: { wb: Workbench }) {
  const problem = useObservable(wb.saveProblem);
  const [busy, setBusy] = useState(false);
  if (!problem) return null;
  const retry = () => {
    setBusy(true);
    void wb.retrySave().finally(() => setBusy(false));
  };
  const button =
    'min-h-8 shrink-0 rounded-full border border-border px-3 font-medium disabled:opacity-60';
  return (
    <div
      role="alert"
      data-testid="save-problem"
      className="fixed top-14 left-1/2 z-50 flex w-max max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl border border-border bg-[var(--color-surface)] px-4 py-2 text-sm shadow-lg"
    >
      <span className="min-w-0">
        <strong>Not being saved.</strong> {problem} Your latest edits are only in this tab.
      </span>
      <button type="button" className={button} disabled={busy} onClick={retry}>
        {busy ? 'Retrying…' : 'Retry'}
      </button>
      <button type="button" className={button} onClick={() => void wb.exportWren()}>
        Save a file
      </button>
    </div>
  );
}
