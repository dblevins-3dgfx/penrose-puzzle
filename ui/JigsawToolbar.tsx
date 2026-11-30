// The jigsaw's single slim top bar: brand, mode switch, New puzzle, Picture,
// Hint, progress, Settings (which holds Puzzle size) and How to Play (spec 9).
import { memo, type ReactNode } from 'react';
import { CircleHelp, Lightbulb, Settings, Shuffle, Sparkles } from 'lucide-react';
import type { PictureStyle } from '../settings';
import { PICTURE_PLUGINS } from '../pictures';

interface Props {
  modeSwitch: ReactNode;
  onNewPuzzle: () => void;
  picture: PictureStyle;
  onPicture: (style: PictureStyle) => void;
  onHint: () => void;
  hintsUsed: number;
  placed: number;
  total: number;
  solved: boolean;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
}

const control =
  'bg-slate-700 hover:bg-slate-600 active:bg-slate-600 disabled:opacity-40 disabled:cursor-not-allowed text-white px-2.5 py-2 sm:py-1.5 min-h-9 sm:min-h-0 rounded-md text-sm flex items-center justify-center gap-1.5';
const selectClass =
  'bg-slate-700 text-white px-2 py-2 sm:py-1.5 min-h-9 sm:min-h-0 rounded-md text-sm max-w-36 sm:max-w-none min-w-0';

export const JigsawToolbar = memo((props: Props) => {
  const hintNote = props.hintsUsed > 0 ? ` (${props.hintsUsed} ${props.hintsUsed === 1 ? 'hint' : 'hints'})` : '';
  return (
    <div
      style={{
        paddingTop: 'max(0.375rem, env(safe-area-inset-top))',
        paddingLeft: 'max(0.5rem, env(safe-area-inset-left))',
        paddingRight: 'max(0.5rem, env(safe-area-inset-right))'
      }}
      className="bg-slate-800/95 border-b border-slate-700/70 pb-1.5 flex items-center justify-between gap-1.5 sm:gap-2 flex-wrap"
    >
      <div className="flex items-center gap-2">
        <h1 className="hidden sm:block text-base sm:text-lg font-bold text-white whitespace-nowrap">
          <span className="hidden xl:inline">Penrose Puzzle</span>
          <span className="xl:hidden">Penrose</span>
        </h1>
        {props.modeSwitch}
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
        <button onClick={props.onNewPuzzle} className={control} title="Start a new puzzle" aria-label="New puzzle">
          <Shuffle size={16} />
          <span className="hidden sm:inline">New puzzle</span>
        </button>

        <select
          value={props.picture}
          onChange={e => props.onPicture(e.target.value as PictureStyle)}
          aria-label="Puzzle picture"
          className={selectClass}
        >
          {PICTURE_PLUGINS.map(p => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>

        <button
          onClick={props.onHint}
          disabled={props.solved}
          className={control}
          title="Place a piece in its correct spot (uses selected piece, or picks a helpful piece from the tray)"
          aria-label="Hint: place a piece"
        >
          <Lightbulb size={16} className="text-amber-300" />
          <span className="hidden sm:inline">Hint</span>
        </button>
      </div>

      <div className="flex items-center gap-1 sm:gap-2.5">
        <div
          className={`text-xs sm:text-sm font-semibold whitespace-nowrap flex items-center gap-1 sm:gap-1.5 ${
            props.solved
              ? 'text-emerald-300 bg-emerald-500/15 border border-emerald-400/40 px-2 sm:px-2.5 py-0.5 rounded-full'
              : 'text-slate-300'
          }`}
          aria-live="polite"
        >
          {props.solved && <Sparkles size={14} className="text-amber-300 shrink-0" />}
          {props.solved ? (
            <>
              <span className="hidden sm:inline">
                Solved! All {props.total} pieces in place{hintNote}
              </span>
              <span className="sm:hidden">Solved!{hintNote}</span>
            </>
          ) : (
            <>
              <span className="hidden sm:inline">
                {props.placed} / {props.total} placed
              </span>
              <span className="sm:hidden">
                {props.placed}/{props.total}
              </span>
            </>
          )}
        </div>
        <button
          onClick={props.onOpenSettings}
          aria-label="Settings"
          title="Settings"
          className="text-slate-300 hover:text-white active:text-white p-2 sm:p-1 rounded-md"
        >
          <Settings size={18} />
        </button>
        <button
          onClick={props.onOpenHelp}
          aria-label="How to Play"
          title="How to Play"
          className="text-slate-300 hover:text-white active:text-white p-2 sm:p-1 rounded-md"
        >
          <CircleHelp size={18} />
        </button>
      </div>
    </div>
  );
});
