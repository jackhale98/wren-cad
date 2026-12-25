/**
 * The part switcher at the head of the feature panel (M6 6.1b): which part of the project is open,
 * and the list to open, add, rename, duplicate and delete parts. Lazy chunk, like the
 * configuration pill: it is not needed for the first frame. The phone's review layout has the
 * Parts tab instead.
 */

import type { DeviceCapabilities } from '@wren-cad/contracts';
import { PartSwitcher } from '@wren-cad/ui';
import type { Workbench } from '../app/workbench';
import { useDoc } from './Inspector';

export default function PartBar({ wb, caps }: { wb: Workbench; caps: DeviceCapabilities }) {
  const doc = useDoc(wb);
  return (
    <PartSwitcher
      parts={doc.parts}
      openId={wb.part?.id ?? null}
      size={caps.density === 'compact' ? 'md' : 'touch'}
      onOpen={(id) => wb.openPart(id)}
      {...(caps.editFeatures
        ? {
            edit: {
              onAdd: () => wb.addPart(),
              onRename: (id: string, name: string) => wb.renamePart(id, name),
              onDuplicate: (id: string) => wb.duplicatePart(id),
              onDelete: (id: string) => wb.removePart(id),
            },
          }
        : {})}
    />
  );
}
