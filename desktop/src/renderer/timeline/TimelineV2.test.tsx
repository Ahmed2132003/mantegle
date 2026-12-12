// @vitest-environment jsdom
// The multi-track timeline component: lanes render, a drag emits one command, the buttons emit split/ripple commands, and a
// locked lane refuses the drag. The rules themselves are tested in trackEdit.test.ts.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import '../src/i18n';
import { TimelineV2 } from './TimelineV2';
import type { Timeline } from '../../engine-ts/timeline';
import type { TimelineCommand } from '../store/timelineCommands';
import { RULER_HEIGHT } from './trackEdit';

const timeline = (): Timeline => ({
  version: 1,
  tracks: [
    {
      id: 'v1',
      kind: 'video',
      clips: [
        { id: 'a', src: 'a.mp4', in: 0, out: 2, start: 0, speed: 1 },
        { id: 'b', src: 'a.mp4', in: 0, out: 2, start: 4, speed: 1 },
      ],
    },
    { id: 'a1', kind: 'audio', clips: [{ id: 'm', src: 'm.wav', in: 0, out: 8, start: 0, speed: 1 }] },
  ],
});

afterEach(cleanup);

describe('TimelineV2', () => {
  test('renders a lane per track with its clips, a ruler and a playhead', () => {
    render(<TimelineV2 timeline={timeline()} width={800} playhead={1} onCommand={() => {}} />);
    expect(screen.getByTestId('timeline-v2')).toBeTruthy();
    expect(screen.getByTestId('timeline-v2-lane-v1').getAttribute('data-kind')).toBe('video');
    expect(screen.getByTestId('timeline-v2-lane-a1').getAttribute('data-kind')).toBe('audio');
    expect(screen.getByTestId('timeline-v2-clip-a')).toBeTruthy();
    expect(screen.getByTestId('timeline-v2-clip-m')).toBeTruthy();
    expect(screen.getByTestId('timeline-v2-playhead')).toBeTruthy();
    expect(screen.getByTestId('timeline-v2-ruler')).toBeTruthy();
  });

  test('dragging a clip emits one move command', () => {
    const onCommand = vi.fn<(c: TimelineCommand) => void>();
    render(<TimelineV2 timeline={timeline()} width={800} playhead={0} onCommand={onCommand} />);
    const lanes = screen.getByTestId('timeline-v2-lanes');
    act(() => {
      lanes.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: RULER_HEIGHT + 20 }));
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 260, clientY: RULER_HEIGHT + 20 }));
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 260 }));
    });
    expect(onCommand).toHaveBeenCalled();
    const cmd = onCommand.mock.calls[onCommand.mock.calls.length - 1][0];
    expect(cmd.label).toMatch(/^Move /);
  });

  test('the split and ripple delete buttons emit commands for the selection', () => {
    const onCommand = vi.fn<(c: TimelineCommand) => void>();
    render(<TimelineV2 timeline={timeline()} width={800} playhead={1} onCommand={onCommand} />);
    const lanes = screen.getByTestId('timeline-v2-lanes');
    // click inside clip a to select it (the default zoom fits the 8 s timeline into 800 px)
    act(() => {
      lanes.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 20, clientY: RULER_HEIGHT + 20 }));
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 20 }));
    });
    expect(screen.getByTestId('timeline-v2-clip-a').getAttribute('data-selected')).toBe('true');
    fireEvent.click(screen.getByTestId('timeline-v2-split'));
    expect(onCommand.mock.calls.some(([c]) => c.label === 'Split a')).toBe(true);
    fireEvent.click(screen.getByTestId('timeline-v2-ripple-delete'));
    expect(onCommand.mock.calls.some(([c]) => /^Delete /.test(c.label))).toBe(true);
  });

  test('a locked lane does not emit a drag command, and the lock button toggles the flag', () => {
    const onCommand = vi.fn<(c: TimelineCommand) => void>();
    const onFlags = vi.fn();
    render(
      <TimelineV2
        timeline={timeline()}
        width={800}
        playhead={0}
        flags={{ v1: { muted: false, locked: true } }}
        onCommand={onCommand}
        onFlags={onFlags}
      />,
    );
    const lanes = screen.getByTestId('timeline-v2-lanes');
    act(() => {
      lanes.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: RULER_HEIGHT + 20 }));
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 300, clientY: RULER_HEIGHT + 20 }));
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 300 }));
    });
    expect(onCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('timeline-v2-lock-v1'));
    expect(onFlags).toHaveBeenCalledWith({ v1: { muted: false, locked: false } });
  });

  test('markers are drawn and the fit button resets the zoom', () => {
    const onView = vi.fn();
    render(
      <TimelineV2
        timeline={timeline()}
        width={800}
        playhead={0}
        markers={[{ id: 'm1', at: 2, label: 'intro' }]}
        view={{ pxPerSec: 200, scrollLeft: 400 }}
        onView={onView}
        onCommand={() => {}}
      />,
    );
    expect(screen.getByTestId('timeline-v2-marker-m1')).toBeTruthy();
    fireEvent.click(screen.getByTestId('timeline-v2-fit'));
    expect(onView).toHaveBeenCalledWith({ pxPerSec: 100, scrollLeft: 0 }); // 800 px / 8 s
  });
});
