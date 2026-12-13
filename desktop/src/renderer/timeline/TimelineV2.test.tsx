// @vitest-environment jsdom
// The multi-track timeline component: lanes render, a drag emits one command, the buttons emit split/ripple commands, and a
// locked lane refuses the drag. The rules themselves are tested in trackEdit.test.ts.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import '../src/i18n';
import { TimelineV2 } from './TimelineV2';
import type { Timeline } from '../../engine-ts/timeline';
import type { TimelineCommand } from '../store/timelineCommands';
import { applyCommand, LANE_HEIGHT, RULER_HEIGHT } from './trackEdit';
import type { MediaDragPayload } from '../media/dragPayload';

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
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 260, clientY: RULER_HEIGHT + 20 }));
    });
    expect(onCommand).toHaveBeenCalledTimes(1);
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

test('a vertical drag previews an empty same-kind lane and moves on release only', () => {
  const tl = timeline();
  tl.tracks.splice(1, 0, { id: 'v2', kind: 'video', clips: [] });
  const onCommand = vi.fn<(c: TimelineCommand) => void>();
  render(<TimelineV2 timeline={tl} width={800} playhead={0} onCommand={onCommand} />);
  const lanes = screen.getByTestId('timeline-v2-lanes');
  act(() => {
    lanes.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 25 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: LANE_HEIGHT + 25 }));
  });
  expect(screen.getByTestId('timeline-v2-lane-v2').contains(screen.getByTestId('timeline-v2-ghost-a'))).toBe(true);
  expect(onCommand).not.toHaveBeenCalled();
  act(() => window.dispatchEvent(new MouseEvent('pointerup', { clientX: 50, clientY: LANE_HEIGHT + 25 })));
  expect(onCommand).toHaveBeenCalledTimes(1);
  const edited = applyCommand(tl, onCommand.mock.calls[0][0]);
  expect(edited.tracks[1].clips[0]).toMatchObject({ id: 'a', start: 0 });
});

test('a focused timeline handles split, ripple delete and history shortcuts', () => {
  const onCommand = vi.fn<(c: TimelineCommand) => void>();
  const onUndo = vi.fn();
  const onRedo = vi.fn();
  render(<TimelineV2 timeline={timeline()} width={800} playhead={1} selection={['a']}
    onCommand={onCommand} onUndo={onUndo} onRedo={onRedo} />);
  const editor = screen.getByTestId('timeline-v2');
  fireEvent.keyDown(editor, { code: 'KeyS' });
  fireEvent.keyDown(editor, { code: 'Delete' });
  fireEvent.keyDown(editor, { code: 'KeyZ', ctrlKey: true });
  fireEvent.keyDown(editor, { code: 'KeyY', ctrlKey: true });
  expect(onCommand.mock.calls.map(([c]) => c.label)).toEqual(['Split a', 'Delete a (close gap)']);
  expect(onUndo).toHaveBeenCalledTimes(1);
  expect(onRedo).toHaveBeenCalledTimes(1);
});

test('a media drag highlights the lane under it and the drop reports the lane and the time', () => {
  const onMediaDrop = vi.fn<(trackId: string, media: MediaDragPayload, at: number) => void>();
  render(
    <TimelineV2 timeline={timeline()} width={800} playhead={0} onCommand={() => {}} onMediaDrop={onMediaDrop} />,
  );
  const lane = screen.getByTestId('timeline-v2-lane-v1');
  lane.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 60, right: 800, bottom: 60, x: 0, y: 0 }) as DOMRect;
  const payload: MediaDragPayload = {
    type: 'mantegle-media',
    version: 1,
    id: 'm1',
    name: 'a.mp4',
    kind: 'video',
    duration: 4,
    w: 1920,
    h: 1080,
    source: 'C:/media/a.mp4',
    proxy: null,
  };
  const dragEvent = (type: string, clientX: number): Event => {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clientX', { value: clientX });
    Object.defineProperty(ev, 'dataTransfer', {
      value: {
        types: ['application/x-mantegle-media'],
        getData: (f: string) => (f === 'application/x-mantegle-media' ? JSON.stringify(payload) : ''),
        dropEffect: '',
      },
    });
    return ev;
  };
  expect(lane.getAttribute('data-media-over')).toBeNull();
  act(() => {
    lane.dispatchEvent(dragEvent('dragover', 200));
  });
  expect(lane.getAttribute('data-media-over')).toBe('true');
  act(() => {
    lane.dispatchEvent(dragEvent('drop', 200));
  });
  expect(lane.getAttribute('data-media-over')).toBeNull();
  expect(onMediaDrop).toHaveBeenCalledTimes(1);
  const [trackId, dropped, at] = onMediaDrop.mock.calls[0];
  expect(trackId).toBe('v1');
  expect(dropped.id).toBe('m1');
  // the 8 s fixture is fitted into 800 px, so 200 px is 2 s
  expect(at).toBeCloseTo(2, 6);
});
