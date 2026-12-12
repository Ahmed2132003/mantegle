// @vitest-environment jsdom
// The app's timeline panel (P44B): the multi-track timeline is mounted, a click on a clip becomes the inspector's selection,
// the ruler moves the playhead, the marker button adds a marker at it, and a project without a timeline says so.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '../src/i18n';
import { TimelinePanelV2 } from './TimelinePanelV2';
import { createPlaybackClock } from '../preview/playbackClock';
import { createHistory } from '../store/commandStack';
import { projectStore, selectionStore } from '../store';
import type { ProjectData } from '../../shared/ipc';
import type { Timeline } from '../../engine-ts/timeline';

const timeline = (): Timeline => ({
  version: 1,
  tracks: [
    {
      id: 'v1',
      kind: 'video',
      clips: [
        { id: 'a', src: 'a.mp4', in: 0, out: 4, start: 0 },
        { id: 'b', src: 'b.mp4', in: 0, out: 4, start: 6 },
      ],
    },
  ],
});

const project = (tl: Timeline | null): ProjectData => ({
  version: 1,
  job: tl ? { timeline: tl } : { video: 'a.mp4' },
  ui: {},
  media: [],
});

const load = (tl: Timeline | null): void => {
  projectStore.setState({
    folder: 'C:/p',
    history: createHistory(project(tl)),
    media: [],
    warnings: [],
    recovery: null,
    dirty: false,
    error: null,
  });
};

beforeEach(() => {
  selectionStore.getState().clear();
  selectionStore.getState().setPlayhead(0);
  selectionStore.getState().setMarkers([]);
  selectionStore.getState().setFlags({});
});

afterEach(() => {
  cleanup();
  projectStore.setState({ folder: null, history: null });
});

/** jsdom has no PointerEvent: dispatch the event React listens for, with the coordinates the handler reads. */
const pointerDown = (el: Element, x: number, y: number): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }));
  });
};

const rect = (el: Element, width: number, height: number): void => {
  el.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0 }) as DOMRect;
};

describe('the timeline panel', () => {
  test('mounts the multi-track timeline of the open project', () => {
    load(timeline());
    render(<TimelinePanelV2 width={800} />);
    expect(screen.getByTestId('timeline-panel')).toBeTruthy();
    expect(screen.getByTestId('timeline-v2')).toBeTruthy();
    expect(screen.getByTestId('timeline-v2-lane-v1').getAttribute('data-kind')).toBe('video');
    expect(screen.getByTestId('timeline-v2-clip-a')).toBeTruthy();
    expect(screen.getByTestId('timeline-v2-clip-b')).toBeTruthy();
  });

  test('a project without a timeline shows the empty state, not a broken editor', () => {
    load(null);
    render(<TimelinePanelV2 width={800} />);
    expect(screen.getByTestId('timeline-panel-empty')).toBeTruthy();
    expect(screen.queryByTestId('timeline-v2')).toBeNull();
  });

  test('clicking a clip selects it, and the inspector target follows', () => {
    load(timeline());
    render(<TimelinePanelV2 width={800} />);
    const lane = screen.getByTestId('timeline-v2-lanes');
    rect(lane, 800, 60);
    // Clip b starts at 6 s; the view is fitted to 10 s, so 6 s sits at 480 px of 800.
    pointerDown(lane, 500, 10);
    expect(selectionStore.getState().selected).toEqual(['b']);
    expect(selectionStore.getState().target).toEqual({ kind: 'clip', clipId: 'b' });
  });

  test('the ruler moves the playhead and the marker button adds a marker there', () => {
    load(timeline());
    render(<TimelinePanelV2 width={800} />);
    const ruler = screen.getByTestId('timeline-v2-ruler');
    rect(ruler, 800, 20);
    pointerDown(ruler, 240, 10);
    const t = selectionStore.getState().playhead;
    expect(t).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('timeline-panel-add-marker'));
    expect(selectionStore.getState().markers).toHaveLength(1);
    expect(selectionStore.getState().markers[0].at).toBeCloseTo(t, 6);
  });

  test('the playhead readout and the track count are shown', () => {
    load(timeline());
    selectionStore.getState().setPlayhead(2.25);
    render(<TimelinePanelV2 width={800} />);
    expect(screen.getByTestId('timeline-panel-playhead').textContent).toBe('2.25s');
    expect(screen.getByTestId('timeline-panel').textContent).toContain('1 tracks');
  });
});

test('mute is written to the job and undo restores the button and track', () => {
  load(timeline());
  try {
    render(<TimelinePanelV2 width={800} />);
    const mute = screen.getByTestId('timeline-v2-mute-v1');
    fireEvent.click(mute);
    const current = () => (projectStore.getState().history?.present.job.timeline as Timeline).tracks[0];
    expect(current().muted).toBe(true);
    expect(mute.getAttribute('aria-pressed')).toBe('true');
    act(() => projectStore.getState().undo());
    expect(current().muted).toBeUndefined();
    expect(mute.getAttribute('aria-pressed')).toBe('false');
  } finally {
    projectStore.getState().dispose();
  }
});

test('the ruler seeks the preview clock, and preview time updates the ruler without seeking back', () => {
  load(timeline());
  const clock = createPlaybackClock();
  const actualSeek = clock.seek;
  clock.seek = vi.fn(actualSeek);
  render(<TimelinePanelV2 width={800} clock={clock} />);
  const ruler = screen.getByTestId('timeline-v2-ruler');
  rect(ruler, 800, 20);
  pointerDown(ruler, 240, 10);
  expect(clock.time()).toBeCloseTo(3);
  expect(screen.getByTestId('timeline-panel-playhead').textContent).toBe('3.00s');
  act(() => clock.store.setState({ time: 4.25 }));
  expect(screen.getByTestId('timeline-panel-playhead').textContent).toBe('4.25s');
  expect(clock.seek).toHaveBeenCalledTimes(1);
});

test('the ruler maps across transitions while retaining an explicit outgoing-tail click', () => {
  const tl = timeline();
  tl.tracks[0].clips[0].transitions = { out: { type: 'fade', duration: 1 } };
  tl.tracks[0].clips[1].start = 4;
  load(tl);
  const clock = createPlaybackClock();
  render(<TimelinePanelV2 width={800} clock={clock} />);
  const ruler = screen.getByTestId('timeline-v2-ruler');
  rect(ruler, 800, 20);
  pointerDown(ruler, 350, 10);
  expect(clock.time()).toBeCloseTo(3.5);
  expect(screen.getByTestId('timeline-panel-playhead').textContent).toBe('3.50s');
  act(() => clock.seek(4));
  expect(screen.getByTestId('timeline-panel-playhead').textContent).toBe('5.00s');
  pointerDown(ruler, 450, 10);
  expect(clock.time()).toBeCloseTo(3.5);
  expect(screen.getByTestId('timeline-panel-playhead').textContent).toBe('4.50s');
});
