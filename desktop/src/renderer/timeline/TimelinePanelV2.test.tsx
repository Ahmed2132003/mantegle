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
import type { MediaDragPayload } from '../media/dragPayload';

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

/** A media drag from the bin: jsdom has no DataTransfer, so the panel reads the shape the bin writes. */
const MEDIA_MIME = 'application/x-mantegle-media';
const media = (over: Partial<MediaDragPayload> = {}): MediaDragPayload => ({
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
  ...over,
});
/** jsdom cannot construct a DragEvent, so the native event carries the fields the handler reads. */
const dragEvent = (type: string, payload: MediaDragPayload, clientX: number): Event => {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clientX', { value: clientX });
  Object.defineProperty(ev, 'dataTransfer', {
    value: {
      types: [MEDIA_MIME],
      getData: (f: string) => (f === MEDIA_MIME ? JSON.stringify(payload) : ''),
      dropEffect: '',
    },
  });
  return ev;
};
const dropOn = (el: Element, payload: MediaDragPayload, clientX: number): void => {
  act(() => {
    el.dispatchEvent(dragEvent('drop', payload, clientX));
  });
};

const emptyLanes = (): Timeline => ({
  version: 1,
  tracks: [
    { id: 'v1', kind: 'video', clips: [] },
    { id: 'a1', kind: 'audio', clips: [] },
  ],
});

describe('reaching the timeline by mouse (P44S)', () => {
  test('the empty panel creates a timeline with a video and an audio lane, and undo removes it', () => {
    load(null);
    render(<TimelinePanelV2 width={800} />);
    try {
      expect(screen.getByTestId('timeline-panel-empty')).toBeTruthy();
      expect(screen.queryByTestId('timeline-v2')).toBeNull();
      fireEvent.click(screen.getByTestId('timeline-panel-new'));
      const tl = (): Timeline | undefined => projectStore.getState().history?.present.job.timeline as Timeline | undefined;
      expect(tl()?.tracks.map((t) => [t.id, t.kind])).toEqual([
        ['v1', 'video'],
        ['a1', 'audio'],
      ]);
      expect(screen.getByTestId('timeline-v2-lane-v1')).toBeTruthy();
      expect(screen.getByTestId('timeline-v2-lane-a1')).toBeTruthy();
      expect(screen.getByTestId('timeline-panel').textContent).toContain('2 tracks');
      act(() => projectStore.getState().undo());
      expect(screen.getByTestId('timeline-panel-empty')).toBeTruthy();
      expect(screen.queryByTestId('timeline-v2')).toBeNull();
    } finally {
      projectStore.getState().dispose();
    }
  });

  test('a timeline with no lanes still offers the button', () => {
    load({ version: 1, tracks: [] });
    render(<TimelinePanelV2 width={800} />);
    try {
      fireEvent.click(screen.getByTestId('timeline-panel-new'));
      expect(screen.getByTestId('timeline-v2-lane-v1')).toBeTruthy();
    } finally {
      projectStore.getState().dispose();
    }
  });

  test('a media item dropped on a lane becomes a clip and is selected', () => {
    load(emptyLanes());
    render(<TimelinePanelV2 width={800} />);
    try {
      const lane = screen.getByTestId('timeline-v2-lane-v1');
      rect(lane, 800, 60);
      // an empty timeline fits to the 0.1 s floor, so the view sits at the 400 px/s maximum: 240 px is 0.6 s
      dropOn(lane, media(), 240);
      const clip = (projectStore.getState().history?.present.job.timeline as Timeline).tracks[0].clips[0];
      expect(clip).toEqual({ id: 'clip-1', src: 'C:/media/a.mp4', in: 0, out: 4, start: 0.6, speed: 1 });
      expect(screen.getByTestId('timeline-v2-clip-clip-1')).toBeTruthy();
      expect(selectionStore.getState().selected).toEqual(['clip-1']);
      expect(selectionStore.getState().target).toEqual({ kind: 'clip', clipId: 'clip-1' });
      expect(screen.queryByTestId('timeline-panel-drop-error')).toBeNull();
    } finally {
      projectStore.getState().dispose();
    }
  });

  test('dropping sound on the video lane is refused with a message and adds nothing', () => {
    load(emptyLanes());
    render(<TimelinePanelV2 width={800} />);
    try {
      const lane = screen.getByTestId('timeline-v2-lane-v1');
      rect(lane, 800, 60);
      dropOn(lane, media({ kind: 'audio', w: 0, h: 0, source: 'C:/media/a.wav' }), 240);
      const tracks = (projectStore.getState().history?.present.job.timeline as Timeline).tracks;
      expect(tracks.every((t) => t.clips.length === 0)).toBe(true);
      expect(projectStore.getState().history?.past.length).toBe(0);
      expect(screen.getByTestId('timeline-panel-drop-error').textContent).toContain('video track');
    } finally {
      projectStore.getState().dispose();
    }
  });
});

describe('with no project open (first launch)', () => {
  test('the panel asks for a project instead of a button that does nothing', () => {
    projectStore.setState({ folder: null, history: null });
    const original = projectStore.getState().newProject;
    const newProject = vi.fn(async () => true);
    projectStore.setState({ newProject });
    render(<TimelinePanelV2 width={800} />);
    try {
      expect(screen.getByTestId('timeline-panel-no-project')).toBeTruthy();
      expect(screen.getByTestId('timeline-panel').textContent).toContain('No project is open');
      // The old dead control: "New timeline" with no history to edit.
      expect(screen.queryByTestId('timeline-panel-new')).toBeNull();
      fireEvent.click(screen.getByTestId('timeline-panel-new-project'));
      expect(newProject).toHaveBeenCalledTimes(1);
    } finally {
      projectStore.setState({ newProject: original });
    }
  });

  test('an open project without a timeline still offers the timeline button', () => {
    load(null);
    render(<TimelinePanelV2 width={800} />);
    expect(screen.queryByTestId('timeline-panel-no-project')).toBeNull();
    expect(screen.getByTestId('timeline-panel-empty')).toBeTruthy();
    expect(screen.getByTestId('timeline-panel-new')).toBeTruthy();
  });
});
