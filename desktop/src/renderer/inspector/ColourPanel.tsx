// Colour panel (P44): the P41 grade keys as sliders, the presets, and the LUT import. The panel sends the WHOLE grade it
// shows (never a lone key), so the cfg always matches what the user sees: a preset stays under the explicit keys, exactly the
// way mt.colour expands it.
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
  COLOUR_ORDER,
  COLOUR_PRESETS,
  COLOUR_PRESET_IDS,
  COLOUR_RANGES,
  DEFAULT_COLOUR,
  colourValue,
} from './catalog';
import type { ColourKey } from './catalog';

export interface ColourPanelProps {
  /** The stored grade (a clip's colour, or the job-level one). Undefined = no grade. */
  colour: Record<string, unknown> | undefined;
  onChange(patch: Record<string, unknown> | null): void;
  /** Opens the file picker; the inspector imports the path it returns. */
  onImportLut?(): void;
  /** 'clip' or 'global' - only the label changes. */
  scope: 'clip' | 'global';
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  marginTop: 4,
  minWidth: 0,
};
const numStyle: CSSProperties = { width: 58, flex: '0 0 auto' };
const sliderStyle: CSSProperties = { flex: '1 1 60px', minWidth: 0 };

/** The stored grade with one key set: the explicit numeric keys and the preset are kept, the LUT path is kept. */
export function gradeWith(
  colour: Record<string, unknown> | undefined,
  key: ColourKey,
  value: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (colour) {
    for (const k of COLOUR_ORDER) {
      const v = colour[k];
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    if (typeof colour['preset'] === 'string' && colour['preset'] !== 'none') out['preset'] = colour['preset'];
    if (typeof colour['lut'] === 'string' && colour['lut'] !== '') out['lut'] = colour['lut'];
  }
  out[key] = value;
  return out;
}

export function ColourPanel({ colour, onChange, onImportLut, scope }: ColourPanelProps) {
  const { t } = useTranslation();
  const lut = typeof colour?.['lut'] === 'string' ? (colour['lut'] as string) : '';
  const preset = typeof colour?.['preset'] === 'string' ? (colour['preset'] as string) : 'none';
  return (
    <div data-testid="inspector-colour">
      <div style={rowStyle}>
        <label htmlFor="col-preset">{t('inspector.colour.preset')}</label>
        <select
          id="col-preset"
          data-testid="inspector-colour-preset"
          value={preset}
          onChange={(e) => {
            const next = e.target.value;
            if (next === 'none') {
              // Keep an explicit grade? No: "none" means no preset, and the keys that came from it go with it.
              const rest: Record<string, unknown> = {};
              if (lut !== '') rest['lut'] = lut;
              onChange(Object.keys(rest).length === 0 ? null : rest);
              return;
            }
            const values = COLOUR_PRESETS[next];
            const out: Record<string, unknown> = { preset: next };
            for (const [k, v] of Object.entries(values)) out[k] = v;
            if (lut !== '') out['lut'] = lut;
            onChange(out);
          }}
        >
          {COLOUR_PRESET_IDS.map((id) => (
            <option key={id} value={id}>
              {t(`inspector.colour.preset_${id}`)}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid="inspector-colour-reset"
          disabled={colour === undefined}
          onClick={() => onChange(null)}
        >
          {t('inspector.colour.reset')}
        </button>
        <span style={{ opacity: 0.6 }}>
          {scope === 'global' ? t('inspector.colour.scopeGlobal') : t('inspector.colour.scopeClip')}
        </span>
      </div>

      {COLOUR_ORDER.map((key) => {
        const [lo, hi] = COLOUR_RANGES[key];
        const value = colourValue(colour, key);
        const step = hi - lo <= 2 ? 0.01 : 1;
        return (
          <div key={key} style={rowStyle}>
            <label htmlFor={`col-${key}`} style={{ minWidth: 72, flex: '0 0 auto' }}>
              {t(`inspector.colour.key_${key}`)}
            </label>
            <input
              id={`col-${key}`}
              data-testid={`inspector-colour-${key}`}
              type="range"
              min={lo}
              max={hi}
              step={step}
              style={sliderStyle}
              value={value}
              onChange={(e) => onChange(gradeWith(colour, key, Number(e.target.value)))}
            />
            <input
              aria-label={t(`inspector.colour.key_${key}`)}
              type="number"
              min={lo}
              max={hi}
              step={step}
              style={numStyle}
              value={Number(value.toFixed(3))}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v) || v < lo || v > hi) return;
                onChange(gradeWith(colour, key, v));
              }}
            />
            <button
              type="button"
              aria-label={t('inspector.colour.neutral', { name: t(`inspector.colour.key_${key}`) })}
              data-testid={`inspector-colour-${key}-neutral`}
              style={{ flex: '0 0 auto' }}
              onClick={() => onChange(gradeWith(colour, key, DEFAULT_COLOUR[key]))}
            >
              ↺
            </button>
          </div>
        );
      })}

      <div style={rowStyle}>
        <label htmlFor="col-lut">{t('inspector.colour.lut')}</label>
        <input
          id="col-lut"
          data-testid="inspector-colour-lut"
          type="text"
          readOnly
          style={{ flex: '1 1 60px', minWidth: 0 }}
          value={lut}
          placeholder={t('inspector.colour.lutNone')}
        />
        <button type="button" data-testid="inspector-colour-lut-import" onClick={() => onImportLut?.()}>
          {t('inspector.colour.lutImport')}
        </button>
        <button
          type="button"
          data-testid="inspector-colour-lut-clear"
          disabled={lut === ''}
          onClick={() => {
            const next = gradeWith(colour, 'brightness', colourValue(colour, 'brightness'));
            delete next['lut'];
            onChange(next);
          }}
        >
          {t('inspector.colour.lutClear')}
        </button>
      </div>
    </div>
  );
}
