'use client';

import { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { LAYOUT_PRESETS, type LayoutPresetId, type WidgetId } from './MissionControlHeader';

const CHORD_TIMEOUT_MS = 900;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

const JUMP_CHORDS: Array<{
  key: string;
  chord: string;
  label: string;
  target: WidgetId;
}> = [
  { key: 'm', chord: 'g m', label: 'Jump to Multigit Status', target: 'multigit' },
  { key: 'q', chord: 'g q', label: 'Jump to Ready Queue', target: 'ready' },
  { key: 's', chord: 'g s', label: 'Jump to Repo Summaries', target: 'summaries' },
  { key: 'g', chord: 'g g', label: 'Jump to DAG Graph Editor', target: 'graph' },
  { key: 'f', chord: 'g f', label: 'Jump to Flow & Agent ROI', target: 'flow' },
];

export type CommandCenterPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectPreset: (presetId: LayoutPresetId) => void;
  onJumpToWidget: (widgetId: WidgetId) => void;
  onOpenProjectSwitcher?: () => void;
  enabled?: boolean;
};

export default function CommandCenterPalette({
  open,
  onOpenChange,
  onSelectPreset,
  onJumpToWidget,
  onOpenProjectSwitcher,
  enabled = true,
}: CommandCenterPaletteProps) {
  const [chordPending, setChordPending] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const clearChord = () => {
      if (timerRef.current != null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setChordPending(false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      // Toggle shortcut cheat sheet with `?`
      if (event.key === '?') {
        event.preventDefault();
        clearChord();
        onOpenChange(!open);
        return;
      }

      // Don't fire navigation/preset chords while the cheat sheet modal is open
      if (open) return;

      const lower = event.key.toLowerCase();

      // Handle second key of `g <key>` chord
      if (chordPending) {
        const match = JUMP_CHORDS.find((item) => item.key === lower);
        clearChord();
        if (match) {
          event.preventDefault();
          onJumpToWidget(match.target);
        }
        return;
      }

      // Arm `g` chord
      if (lower === 'g') {
        event.preventDefault();
        setChordPending(true);
        timerRef.current = setTimeout(() => {
          setChordPending(false);
          timerRef.current = null;
        }, CHORD_TIMEOUT_MS);
        return;
      }

      // Switch layout presets with 1-5
      const preset = LAYOUT_PRESETS.find((item) => item.shortcutKey === event.key);
      if (preset) {
        event.preventDefault();
        onSelectPreset(preset.id);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (timerRef.current != null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [enabled, open, chordPending, onOpenChange, onSelectPreset, onJumpToWidget]);

  return (
    <>
      {chordPending && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-5 bottom-5 z-50 flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs shadow-md"
        >
          <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium">
            g
          </kbd>
          <span className="text-muted-foreground">m multigit · q queue · s summaries · g graph · f flow</span>
        </div>
      )}

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Keyboard className="size-4 text-muted-foreground" />
              Command Center Shortcuts
            </DialogTitle>
            <DialogDescription className="text-xs">
              Press a chord or key when focus is outside a text field. Click any row to run it now.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4 text-xs">
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium uppercase tracking-wide text-subtle-foreground text-[11px]">
                Jump to Section
              </h3>
              <ul className="divide-y divide-divider rounded-md bg-muted/30">
                {JUMP_CHORDS.map((item) => (
                  <li key={item.chord}>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenChange(false);
                        onJumpToWidget(item.target);
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/60"
                    >
                      <span className="text-foreground">{item.label}</span>
                      <ChordKeys keys={item.chord.split(' ')} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium uppercase tracking-wide text-subtle-foreground text-[11px]">
                Layout Presets
              </h3>
              <ul className="divide-y divide-divider rounded-md bg-muted/30">
                {LAYOUT_PRESETS.map((preset) => (
                  <li key={preset.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenChange(false);
                        onSelectPreset(preset.id);
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/60"
                    >
                      <span className="flex flex-col">
                        <span className="text-foreground">{preset.label}</span>
                        <span className="text-[11px] text-muted-foreground">
                          {preset.description}
                        </span>
                      </span>
                      <ChordKeys keys={[preset.shortcutKey]} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium uppercase tracking-wide text-subtle-foreground text-[11px]">
                Global &amp; Ready Queue
              </h3>
              <ul className="divide-y divide-divider rounded-md bg-muted/30">
                {onOpenProjectSwitcher && (
                  <li>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenProjectSwitcher();
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/60"
                    >
                      <span className="text-foreground">Project Quick Switcher</span>
                      <ChordKeys keys={['⌘', '⇧', 'P']} />
                    </button>
                  </li>
                )}
                <li className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="text-foreground">Toggle shortcuts cheat sheet</span>
                  <ChordKeys keys={['?']} />
                </li>
                <li className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="text-foreground">Ready queue: move / open / claim / delegate</span>
                  <ChordKeys keys={['j', 'k', '↵', 'c', 'd']} />
                </li>
              </ul>
            </section>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ChordKeys({ keys }: { keys: string[] }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {keys.map((key) => (
        <kbd
          key={key}
          className="inline-flex min-w-5 items-center justify-center rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground"
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}
