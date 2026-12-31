import type { SheetNote } from '@wren-cad/contracts';
import { Trash2 } from 'lucide-react';
import { Section } from '../components/controls';
import { Button } from '../components/primitives';
import { DraftTextField } from './DraftTextField';

export interface NoteInspectorProps {
  note: SheetNote;
  onText(text: string): void;
  onDelete(): void;
  size?: 'md' | 'touch';
}

/** The text of a free note on a sheet. */
export function NoteInspector({ note, onText, onDelete, size = 'md' }: NoteInspectorProps) {
  return (
    <>
      <Section title="Note">
        <DraftTextField
          key={note.id}
          label="Note text"
          value={note.text}
          rows={5}
          onCommit={(text) => text.trim() !== '' && onText(text)}
          className="w-full rounded-md border border-border bg-bg-subtle px-3 py-2 text-sm text-fg"
        />
        <p className="text-2xs text-fg-subtle">
          Enter or leaving the field stores it; Shift+Enter: new line. Drag the note to move it.
        </p>
      </Section>
      <Section title="On this sheet">
        <Button
          variant="secondary"
          size={size}
          icon={<Trash2 className="size-4" />}
          onClick={onDelete}
          data-testid="delete-note"
        >
          Delete note
        </Button>
      </Section>
    </>
  );
}
