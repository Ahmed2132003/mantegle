// Keyframe editor (P44): a basic curve view with add/remove points and easing. Pure presentation over keyframes.ts - every
// change leaves as the new track set, which the inspector turns into one cfg command.
import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EASES,
  PROPS,
  addPoint,
  curveGeometry,
  neutralValue,
  removePoint,
  setEase,
  tracksEmpty,
  valueWindow,
} from './keyframes';
import type { KeyEase, KeyProp, KeyTrack, KeyTracks } from './keyframes';

export interface KeyframeEditorProps {
  tracks: KeyTracks;
  /** The item's length in local seconds; the curve spans 0..duration. */
  duration: number;
  onChange(tracks: KeyTracks | null): void;
  width?: number;
  height?: number;
}

const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 };
const numStyle: CSSProperties = { width: 64 };

export function KeyframeEditor({
  tracks,
  duration,
  onChange,
  width = 260,
  height = 96,
}: KeyframeEditorProps) {
  const { t } = useTranslation();
  const [prop, setProp] = useState<KeyProp>(() => {
    const withPoints = PROPS.find((p) => (tracks[p]?.points.length ?? 0) > 0);
    return withPoints ?? 'x';
  });
  const [selected, setSelected] = useState<number | null>(null);
  const track: KeyTrack | undefined = tracks[prop];
  const span = Math.max(duration, 0.1);
  const geometry = useMemo(
    () => curveGeometry(track, prop, span, width, height),
    [track, prop, span, width, height],
  );
  const window = useMemo(() => valueWindow(prop, track?.points ?? []), [track, prop]);

  const emit = (next: KeyTrack | null): void => {
    const out: KeyTracks = { ...tracks };
    if (next === null || next.points.length === 0) delete out[prop];
    else out[prop] = next;
    onChange(tracksEmpty(out) ? null : out);
  };

  const addAt = (fraction: number, value: number): void => {
    const at = Math.max(0, Math.min(span, fraction * span));
    const base = track ?? { prop, points: [] };
    const easeName: KeyEase = base.points[base.points.length - 1]?.ease ?? 'linear';
    const next = addPoint(base, { t: at, v: value, ease: easeName });
    emit(next);
    setSelected(next.points.findIndex((p) => Math.abs(p.t - at) <= 1e-9));
  };

  const onCurveClick = (e: React.MouseEvent<SVGSVGElement>): void => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    const fx = (e.clientX - box.left) / box.width;
    const fy = (e.clientY - box.top) / box.height;
    const value = window.min + (1 - Math.max(0, Math.min(1, fy))) * (window.max - window.min);
    addAt(Math.max(0, Math.min(1, fx)), Math.round(value * 1000) / 1000);
  };

  return (
    <div data-testid="inspector-keyframes">
      <div style={rowStyle}>
        <label htmlFor="kf-prop">{t('inspector.keyframes.prop')}</label>
        <select
          id="kf-prop"
          data-testid="inspector-keyframe-prop"
          value={prop}
          onChange={(e) => {
            setProp(e.target.value as KeyProp);
            setSelected(null);
          }}
        >
          {PROPS.map((p) => (
            <option key={p} value={p}>
              {t(`inspector.keyframes.prop_${p}`)}
            </option>
          ))}
        </select>
        <button type="button" data-testid="inspector-keyframe-add" onClick={() => addAt(0.5, neutralValue(prop))}>
          {t('inspector.keyframes.add')}
        </button>
        <button
          type="button"
          data-testid="inspector-keyframe-clear"
          disabled={!track}
          onClick={() => {
            emit(null);
            setSelected(null);
          }}
        >
          {t('inspector.keyframes.clear')}
        </button>
      </div>

      <svg
        data-testid="inspector-keyframe-curve"
        role="img"
        aria-label={t('inspector.keyframes.curve')}
        width={width}
        height={height}
        style={{ display: 'block', marginTop: 6, background: '#111', border: '1px solid #333' }}
        onClick={onCurveClick}
      >
        <line x1={0} y1={height - 1} x2={width} y2={height - 1} stroke="#333" strokeWidth={1} />
        {geometry.path === '' ? null : (
          <path d={geometry.path} fill="none" stroke="#4ea1ff" strokeWidth={1.5} />
        )}
        {geometry.points.map((p) => (
          <circle
            key={p.index}
            data-testid={`inspector-keyframe-point-${p.index}`}
            cx={p.x}
            cy={p.y}
            r={p.index === selected ? 5 : 3.5}
            fill={p.index === selected ? '#ffcc00' : '#ffffff'}
            onClick={(e) => {
              e.stopPropagation();
              setSelected(p.index);
            }}
          />
        ))}
      </svg>

      <div data-testid="inspector-keyframe-list">
        {(track?.points ?? []).map((p, i) => (
          <div key={`${p.t}-${i}`} style={rowStyle}>
            <input
              aria-label={t('inspector.keyframes.time')}
              type="number"
              step={0.1}
              min={0}
              max={span}
              style={numStyle}
              value={Number(p.t.toFixed(3))}
              onChange={(e) => {
                const t2 = Number(e.target.value);
                if (!Number.isFinite(t2) || t2 < 0) return;
                emit(addPoint(track as KeyTrack, { t: Math.min(span, t2), v: p.v, ease: p.ease }));
              }}
            />
            <input
              aria-label={t('inspector.keyframes.value')}
              type="number"
              step={0.01}
              style={numStyle}
              value={Number(p.v.toFixed(3))}
              onChange={(e) => {
                const v2 = Number(e.target.value);
                if (!Number.isFinite(v2)) return;
                emit(addPoint(track as KeyTrack, { t: p.t, v: v2, ease: p.ease }));
              }}
            />
            <select
              aria-label={t('inspector.keyframes.ease')}
              value={p.ease}
              onChange={(e) => emit(setEase(track as KeyTrack, i, e.target.value as KeyEase))}
            >
              {EASES.map((e2) => (
                <option key={e2} value={e2}>
                  {t(`inspector.keyframes.ease_${e2.replace('-', '_')}`)}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={t('inspector.keyframes.remove')}
              data-testid={`inspector-keyframe-remove-${i}`}
              onClick={() => {
                const next = removePoint(track as KeyTrack, i);
                emit(next);
                setSelected(null);
              }}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      {track ? null : (
        <div style={{ opacity: 0.7, marginTop: 4 }}>{t('inspector.keyframes.empty')}</div>
      )}
    </div>
  );
}
