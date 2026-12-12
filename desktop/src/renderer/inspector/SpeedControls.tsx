// Speed controls (P44): speed, pitch mode, reverse, freeze and ramp - the P40 cfg keys, with the same limits the engine
// enforces (0.25x..4x, ramp speeds inside the same range, a freeze needs a point and a positive duration).
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_SPEED, SPEED_MIN } from '../../engine-ts/timeline';
import type { SpeedPatch } from './inspectorCommands';

export interface SpeedControlsProps {
  speed: number;
  pitch: 'preserve' | 'shift';
  reverse: boolean;
  freeze: { at: number; duration: number } | null;
  ramp: Array<{ at: number; speed: number }> | null;
  /** The clip's source range, so the freeze point and the ramp times stay inside the material. */
  sourceIn: number;
  sourceOut: number;
  onChange(patch: SpeedPatch): void;
}

const PRESETS = [0.5, 1, 1.5, 2, 4] as const;
const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 };
const numStyle: CSSProperties = { width: 72 };

export function SpeedControls({
  speed,
  pitch,
  reverse,
  freeze,
  ramp,
  sourceIn,
  sourceOut,
  onChange,
}: SpeedControlsProps) {
  const { t } = useTranslation();
  const keys = ramp ?? [];
  return (
    <div data-testid="inspector-speed">
      <div style={rowStyle}>
        <label htmlFor="sp-speed">{t('inspector.speed.speed')}</label>
        <input
          id="sp-speed"
          data-testid="inspector-speed-slider"
          type="range"
          min={SPEED_MIN}
          max={MAX_SPEED}
          step={0.05}
          value={speed}
          onChange={(e) => onChange({ speed: Number(e.target.value) })}
        />
        <input
          aria-label={t('inspector.speed.speed')}
          data-testid="inspector-speed-number"
          type="number"
          min={SPEED_MIN}
          max={MAX_SPEED}
          step={0.05}
          style={numStyle}
          value={Number(speed.toFixed(2))}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (!Number.isFinite(v) || v < SPEED_MIN || v > MAX_SPEED) return;
            onChange({ speed: v });
          }}
        />
      </div>
      <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
        {PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            data-testid={`inspector-speed-preset-${p}`}
            aria-pressed={Math.abs(speed - p) < 1e-9}
            style={{ fontWeight: Math.abs(speed - p) < 1e-9 ? 700 : 400 }}
            onClick={() => onChange({ speed: p })}
          >
            {p}x
          </button>
        ))}
      </div>
      <div style={rowStyle}>
        <label htmlFor="sp-pitch">{t('inspector.speed.pitch')}</label>
        <select
          id="sp-pitch"
          data-testid="inspector-speed-pitch"
          value={pitch}
          onChange={(e) => onChange({ pitch: e.target.value as 'preserve' | 'shift' })}
        >
          <option value="preserve">{t('inspector.speed.pitch_preserve')}</option>
          <option value="shift">{t('inspector.speed.pitch_shift')}</option>
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            data-testid="inspector-speed-reverse"
            checked={reverse}
            onChange={(e) => onChange({ reverse: e.target.checked })}
          />
          {t('inspector.speed.reverse')}
        </label>
      </div>
      <div style={rowStyle}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            data-testid="inspector-speed-freeze"
            checked={freeze !== null}
            onChange={(e) =>
              onChange({
                freeze: e.target.checked
                  ? { at: sourceIn, duration: Math.max(0.5, Math.min(2, sourceOut - sourceIn)) }
                  : null,
              })
            }
          />
          {t('inspector.speed.freeze')}
        </label>
        {freeze ? (
          <>
            <input
              aria-label={t('inspector.speed.freezeAt')}
              data-testid="inspector-speed-freeze-at"
              type="number"
              min={sourceIn}
              max={sourceOut}
              step={0.1}
              style={numStyle}
              value={Number(freeze.at.toFixed(3))}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v)) return;
                onChange({ freeze: { at: Math.max(sourceIn, Math.min(sourceOut, v)), duration: freeze.duration } });
              }}
            />
            <input
              aria-label={t('inspector.speed.freezeDuration')}
              data-testid="inspector-speed-freeze-duration"
              type="number"
              min={0.05}
              step={0.1}
              style={numStyle}
              value={Number(freeze.duration.toFixed(2))}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v) || v <= 0) return;
                onChange({ freeze: { at: freeze.at, duration: v } });
              }}
            />
          </>
        ) : null}
      </div>

      <div style={{ marginTop: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>{t('inspector.speed.ramp')}</span>
          <button
            type="button"
            data-testid="inspector-speed-ramp-add"
            onClick={() => {
              const at = keys.length === 0 ? sourceIn : Math.min(sourceOut, keys[keys.length - 1].at + 1);
              onChange({ ramp: [...keys, { at, speed: 1 }] });
            }}
          >
            {t('inspector.speed.rampAdd')}
          </button>
          <button
            type="button"
            data-testid="inspector-speed-ramp-clear"
            disabled={keys.length === 0}
            onClick={() => onChange({ ramp: null })}
          >
            {t('inspector.speed.rampClear')}
          </button>
        </div>
        {keys.map((k, i) => (
          <div key={`${k.at}-${i}`} style={rowStyle}>
            <input
              aria-label={t('inspector.speed.rampAt')}
              type="number"
              min={sourceIn}
              max={sourceOut}
              step={0.1}
              style={numStyle}
              value={Number(k.at.toFixed(3))}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v)) return;
                const next = keys.map((x, j) =>
                  j === i ? { at: Math.max(sourceIn, Math.min(sourceOut, v)), speed: x.speed } : x,
                );
                onChange({ ramp: next });
              }}
            />
            <input
              aria-label={t('inspector.speed.rampSpeed')}
              type="number"
              min={SPEED_MIN}
              max={MAX_SPEED}
              step={0.05}
              style={numStyle}
              value={Number(k.speed.toFixed(2))}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v) || v < SPEED_MIN || v > MAX_SPEED) return;
                const next = keys.map((x, j) => (j === i ? { at: x.at, speed: v } : x));
                onChange({ ramp: next });
              }}
            />
            <button
              type="button"
              aria-label={t('inspector.speed.rampRemove')}
              data-testid={`inspector-speed-ramp-remove-${i}`}
              onClick={() => onChange({ ramp: keys.filter((_, j) => j !== i) })}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
