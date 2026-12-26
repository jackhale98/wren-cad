/**
 * Settings (PLAN 9.4, M3.5): mouse navigation and the keymap. A panel over the view, not a modal
 * dialog: nothing is trapped, the model stays live behind it, Esc or Close dismisses it. Lazy
 * (the keymap editor and its reserved-key table are never on the initial route).
 */

import {
  IconButton,
  KeymapEditor,
  type LayoutMap,
  MotionButtonMapping,
  MotionDiagnostics,
  MotionSettingsSection,
  NavigationSettings,
  readLayoutMap,
  Segmented,
  Switch,
} from '@wren-cad/ui';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { APP_COMMANDS, withRightClickFinishes } from '../app/input';
import {
  ensureMotionPrefs,
  setMotionButtons,
  setMotionSettings,
  useMotionState,
} from '../app/motion';
import { useObservable } from '../app/observable';
import type { Workbench } from '../app/workbench';
import { RadialSettings } from './RadialSettings';

export default function SettingsPanel({ wb, touch }: { wb: Workbench; touch: boolean }) {
  const ui = useObservable(wb.ui);
  const input = useObservable(wb.input);
  useState(() => ensureMotionPrefs(wb));
  const prefs = useObservable(wb.motionPrefs) ?? ensureMotionPrefs(wb);
  const device = useObservable(wb.motionInput);
  const motionState = useMotionState(device);
  const [seenButtons, setSeenButtons] = useState(0);
  const pressed = motionState.path === 'webhid' ? motionState.buttons : [];
  const topPressed = Math.max(0, ...pressed);
  useEffect(() => {
    if (topPressed > 0) setSeenButtons((n) => Math.max(n, topPressed));
  }, [topPressed]);
  // Pairing needs a user gesture: it is called straight from the button's click handler.
  const pair = () => {
    void device?.pair().catch(() => {});
  };
  const [layout, setLayout] = useState<LayoutMap | null>(null);
  const panel = useRef<HTMLElement>(null);
  const tab = ui.settings ?? 'navigation';
  const fullEditor = useObservable(wb.fullEditor);
  const previewAssemblies = useObservable(wb.previewAssemblies);
  const canEdit = useObservable(wb.capabilities).editFeatures;

  useEffect(() => {
    let live = true;
    void readLayoutMap().then((m) => live && setLayout(m ?? null));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('h2')?.focus();
  }, []);

  return (
    <section
      ref={panel}
      aria-label="Settings"
      data-testid="settings-panel"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          wb.closeSettings();
        }
      }}
      className="w-panel pointer-events-auto absolute z-[4] flex flex-col overflow-hidden"
      style={
        touch
          ? {
              top: 'var(--chrome-top, 3.5rem)',
              left: 'max(var(--chrome-left, 0px), 0.5rem)',
              right: '0.5rem',
              bottom: 'calc(var(--chrome-bottom, 0px) + 0.5rem)',
            }
          : {
              top: '3.5rem',
              right: '0.75rem',
              width: 'min(400px, calc(100% - 1.5rem))',
              // Down to the command bar, not under it.
              maxHeight: 'calc(100% - 3.5rem - var(--chrome-bottom, 80px) - 0.75rem)',
            }
      }
    >
      <header className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
        <h2 tabIndex={-1} className="flex-1 text-ui font-semibold outline-none">
          Settings
        </h2>
        <IconButton
          label="Close settings"
          icon={<X className="size-4" />}
          onClick={() => wb.closeSettings()}
          data-testid="settings-close"
        />
      </header>
      {wb.policy.fullEditorOptional ? (
        <div className="border-b border-border px-3.5 py-2.5">
          <Switch
            label="Use full editor"
            checked={fullEditor}
            onChange={(on) => wb.setFullEditor(on)}
            className={touch ? 'min-h-11' : ''}
          />
          <p className="mt-1 text-2xs text-fg-subtle">
            The desktop layout with touch-size controls: sketches, features and drawings become
            editable. Your document stays as it is.
          </p>
        </div>
      ) : null}
      {canEdit ? (
        <div className="border-b border-border px-3.5 py-2.5">
          <Switch
            label="Preview: assemblies"
            checked={previewAssemblies}
            onChange={(on) => wb.setPreviewAssemblies(on)}
            className={touch ? 'min-h-11' : ''}
          />
          <p className="mt-1 text-2xs text-fg-subtle">
            Put parts of a project together and fasten them. Unfinished: a project with an assembly
            needs this version of Wren or a later one.
          </p>
        </div>
      ) : null}
      <div className="px-3.5 pt-3">
        <Segmented
          label="Settings section"
          size={touch ? 'touch' : 'md'}
          value={tab}
          onChange={(v) => wb.patchUi({ settings: v })}
          options={[
            { value: 'navigation', label: 'Navigation' },
            { value: 'keyboard', label: 'Keyboard' },
            { value: 'motion', label: '3D mouse' },
            { value: 'radial', label: 'Radial menu' },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
        {tab === 'navigation' ? (
          <>
            <NavigationSettings
              value={input.navigation}
              onChange={(n) => wb.setNavigationSettings(n)}
              rightClickFinishes={input.rightClickFinishes !== false}
              onRightClickFinishesChange={(on) =>
                wb.input.set((s) => withRightClickFinishes(s, on))
              }
              size={touch ? 'touch' : 'md'}
            />
            <p className="mt-3 text-xs text-fg-muted">
              3D mouse pairing, sensitivity and direction are in the{' '}
              <button type="button" className="underline" onClick={() => wb.openSettings('motion')}>
                3D mouse
              </button>{' '}
              tab.
            </p>
          </>
        ) : tab === 'motion' ? (
          // Owner: the direction switches were not found at the bottom of Navigation. The 3D
          // mouse tab holds everything about it: settings first, then live diagnostics.
          <>
            <MotionSettingsSection
              value={prefs.settings}
              onChange={(s) => setMotionSettings(wb, s)}
              state={motionState}
              onPair={pair}
              size={touch ? 'touch' : 'md'}
              className="px-0"
            />
            <MotionDiagnostics state={motionState} onPair={pair} size={touch ? 'touch' : 'md'} />
          </>
        ) : tab === 'radial' ? (
          <RadialSettings size={touch ? 'touch' : 'md'} />
        ) : (
          <KeymapEditor
            commands={APP_COMMANDS}
            overrides={input.keymap}
            onChange={(o) => wb.setKeymapOverrides(o)}
            layout={layout}
            size={touch ? 'touch' : 'md'}
            footer={
              <MotionButtonMapping
                map={prefs.buttons}
                onChange={(m) => setMotionButtons(wb, m)}
                seen={seenButtons}
                pressed={pressed}
                size={touch ? 'touch' : 'md'}
              />
            }
          />
        )}
      </div>
    </section>
  );
}
