// Minimal waveform bars for a media item: the engine's peaks (0..1) reduced to at most MAX_BARS bars.
export const MAX_BARS = 32;

/** Keeps the loudest peak of every group, so short loud sounds stay visible. */
export function downsamplePeaks(peaks: readonly number[], bars: number = MAX_BARS): number[] {
  if (peaks.length <= bars) return [...peaks];
  const out: number[] = [];
  for (let i = 0; i < bars; i += 1) {
    const from = Math.floor((i * peaks.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / bars));
    out.push(Math.max(...peaks.slice(from, to)));
  }
  return out;
}

export function Waveform({ id, peaks }: { id: string; peaks: readonly number[] }) {
  if (peaks.length === 0) return null;
  const bars = downsamplePeaks(peaks);
  return (
    <div
      data-testid={`media-wave-${id}`}
      data-bars={bars.length}
      aria-hidden="true"
      dir="ltr"
      style={{ display: 'flex', alignItems: 'center', gap: 1, height: 16, marginTop: 2 }}
    >
      {bars.map((p, i) => (
        <span
          key={i}
          style={{
            flex: 1,
            minWidth: 1,
            height: `${Math.max(4, Math.round(Math.min(1, Math.max(0, p)) * 100))}%`,
            background: 'currentColor',
            opacity: 0.6,
          }}
        />
      ))}
    </div>
  );
}
