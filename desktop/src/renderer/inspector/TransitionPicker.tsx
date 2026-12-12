// Transition picker (P44): picks the transition on one side of a clip and its duration. The list is the shipped catalogue
// (catalog.ts mirrors manifests/transitions.json), so only transitions the renderer accepts can be chosen.
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { TransitionType } from '../../engine-ts/timeline';
import { TRANSITION_CATALOGUE, TRANSITION_DEFAULT_DURATION, TRANSITION_MAX_DURATION } from './catalog';
import type { TransitionSide } from './inspectorCommands';

export interface TransitionPickerProps {
  side: TransitionSide;
  type: TransitionType | null;
  duration: number;
  onSide(side: TransitionSide): void;
  onChange(type: TransitionType | null, duration: number): void;
}

const rowStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 };

export function TransitionPicker({
  side,
  type,
  duration,
  onSide,
  onChange,
}: TransitionPickerProps) {
  const { t } = useTranslation();
  const current: TransitionType = type ?? 'none';
  const shown = type === null ? 0 : duration;
  return (
    <div data-testid="inspector-transitions">
      <div style={{ display: 'flex', gap: 4 }}>
        {(['out', 'in'] as const).map((s) => (
          <button
            key={s}
            type="button"
            data-testid={`inspector-transition-side-${s}`}
            aria-pressed={side === s}
            style={{ fontWeight: side === s ? 700 : 400 }}
            onClick={() => onSide(s)}
          >
            {t(`inspector.transitions.side_${s}`)}
          </button>
        ))}
      </div>
      <div style={rowStyle}>
        {TRANSITION_CATALOGUE.map((entry) => (
          <button
            key={entry.id}
            type="button"
            data-testid={`inspector-transition-${entry.id}`}
            aria-pressed={current === entry.id}
            style={{ fontWeight: current === entry.id ? 700 : 400 }}
            onClick={() =>
              onChange(
                entry.id === 'none' ? null : entry.id,
                entry.id === 'none' ? 0 : shown > 0 ? shown : TRANSITION_DEFAULT_DURATION,
              )
            }
          >
            {t(`inspector.transitions.type_${entry.id}`)}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
        <label htmlFor="tr-duration">{t('inspector.transitions.duration')}</label>
        <input
          id="tr-duration"
          data-testid="inspector-transition-duration"
          type="number"
          min={0}
          max={TRANSITION_MAX_DURATION}
          step={0.1}
          style={{ width: 72 }}
          value={Number(shown.toFixed(2))}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (!Number.isFinite(v) || v < 0 || v > TRANSITION_MAX_DURATION) return;
            onChange(v === 0 || type === null ? null : type, v);
          }}
        />
        <span style={{ opacity: 0.7 }}>
          {t('inspector.transitions.joins', { side: t(`inspector.transitions.side_${side}`) })}
        </span>
      </div>
    </div>
  );
}
