import { useEffect, useRef } from 'react';
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';

const KEY_STEP = 16;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function growth(axis: 'col' | 'row', dx: number, dy: number, invert: boolean): number {
  if (axis === 'row') return -dy; // dragging up grows the bottom panel
  const rtl = document.documentElement.dir === 'rtl' ? -1 : 1;
  return dx * rtl * (invert ? -1 : 1);
}

interface SplitterProps {
  testId: string;
  axis: 'col' | 'row';
  value: number;
  min: number;
  max: number;
  label: string;
  /** true when the controlled panel sits at the inline-end side of the splitter */
  invert?: boolean;
  onChange: (value: number) => void;
}

export function Splitter({
  testId,
  axis,
  value,
  min,
  max,
  label,
  invert = false,
  onChange,
}: SplitterProps) {
  const stopDrag = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      if (stopDrag.current) stopDrag.current();
    },
    [],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const base = value;
    const move = (ev: PointerEvent) => {
      const g = growth(axis, ev.clientX - startX, ev.clientY - startY, invert);
      onChange(clamp(base + g, min, max));
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      stopDrag.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    stopDrag.current = end;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [-KEY_STEP, 0],
      ArrowRight: [KEY_STEP, 0],
      ArrowUp: [0, -KEY_STEP],
      ArrowDown: [0, KEY_STEP],
    };
    const step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    onChange(clamp(value + growth(axis, step[0], step[1], invert), min, max));
  };

  return (
    <div
      className={`splitter splitter--${axis}`}
      data-testid={testId}
      role="separator"
      aria-orientation={axis === 'col' ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={Math.round(Math.max(min, max))}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
