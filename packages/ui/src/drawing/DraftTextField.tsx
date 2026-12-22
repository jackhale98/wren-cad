import { type KeyboardEvent, useState } from 'react';

export interface DraftTextFieldProps {
  label: string;
  value: string;
  /** Called once per edit, on Enter or blur, and only when the text changed. */
  onCommit(text: string): void;
  /** Several lines: Enter still commits, Shift+Enter starts a new line. */
  rows?: number;
  placeholder?: string;
  maxLength?: number;
  /** Applied while typing (a datum letter is upper case). */
  transform?(text: string): string;
  /** The text as typed so far, for a hint beside the field; `null` when there is no draft. */
  onDraft?(text: string | null): void;
  invalid?: boolean;
  className?: string;
}

/**
 * An inline text of the drawing, typed as a draft and stored once, on Enter or when the field is
 * left: one edit is one undo step, and the sheet is not rebuilt per keystroke. Escape puts the
 * stored text back.
 */
export function DraftTextField({
  label,
  value,
  onCommit,
  rows,
  placeholder,
  maxLength,
  transform,
  onDraft,
  invalid,
  className,
}: DraftTextFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const put = (text: string | null) => {
    setDraft(text);
    onDraft?.(text);
  };
  const commit = () => {
    if (draft === null) return;
    put(null);
    if (draft !== value) onCommit(draft);
  };
  const common = {
    'aria-label': label,
    'aria-invalid': invalid || undefined,
    value: draft ?? value,
    placeholder,
    maxLength,
    className,
    onChange: (e: { target: { value: string } }) =>
      put(transform ? transform(e.target.value) : e.target.value),
    onBlur: commit,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Enter' && !(rows !== undefined && e.shiftKey)) {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape' && draft !== null) {
        e.preventDefault();
        e.stopPropagation();
        put(null);
      }
    },
  };
  return rows !== undefined ? <textarea {...common} rows={rows} /> : <input {...common} />;
}
