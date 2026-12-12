// @vitest-environment jsdom
// The inspector panels in jsdom: a click must produce the cfg command for that panel, the preview banner must flag the edits
// the live preview cannot show, and the accurate-frame button must ask for the frame at the edit's first second.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../src/i18n';
import { Inspector, InspectorConnected } from './Inspector';
import { projectStore, selectionStore, createHistory } from '../store';
import type { InspectorTarget } from './Inspector';
import type { InspectorCommand } from './inspectorCommands';
import { PREVIEW_NOTES, needsAccurateFrame } from './previewFlags';

const job = () => ({
  timeline: {
    version: 1,
    tracks: [
      {
        id: 'v1',
        kind: 'video',
        clips: [
          { id: 'a', src: 'a.mp4', in: 0, out: 4, start: 2 },
          { id: 'b', src: 'b.mp4', in: 0, out: 4, start: 6 },
        ],
      },
    ],
  },
  texts: [{ start: 0, end: 4, text: 'hi', keyframes: [{ prop: 'x', points: [{ t: 0, v: 0, ease: 'linear' }] }] }],
  elements: [],
});

const CLIP: InspectorTarget = { kind: 'clip', clipId: 'a' };
const ITEM: InspectorTarget = { kind: 'item', itemKind: 'texts', index: 0 };

/** A project as the store holds it: the command recipes edit {job}. */
const project = () => ({ job: job() });

const button = (testId: string): HTMLButtonElement => screen.getByTestId(testId) as HTMLButtonElement;
const input = (testId: string): HTMLInputElement => screen.getByTestId(testId) as HTMLInputElement;

afterEach(cleanup);

describe('a selected clip', () => {
  test('the transition picker emits a transition command and the side switches', () => {
    const commands: InspectorCommand[] = [];
    render(<Inspector job={job()} target={CLIP} onCommand={(c) => commands.push(c)} />);
    fireEvent.click(button('inspector-transition-fade'));
    expect(commands).toHaveLength(1);
    expect(commands[0].label).toContain('fade');
    const next = project();
    commands[0].recipe(next as never);
    expect(
      (next.job.timeline.tracks[0].clips[0] as { transitions?: unknown }).transitions,
    ).toEqual({ out: { type: 'fade', duration: 0.5 } });
    cleanup();
    // The panel reads the stored transition back, and switching the side shows the other one (none here).
    render(<Inspector job={next.job} target={CLIP} onCommand={() => {}} />);
    expect(button('inspector-transition-fade').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('inspector-transition-side-in'));
    expect(button('inspector-transition-fade').getAttribute('aria-pressed')).toBe('false');
  });

  test('the speed panel emits a speed patch, and a preset writes its value', () => {
    const commands: InspectorCommand[] = [];
    render(<Inspector job={job()} target={CLIP} onCommand={(c) => commands.push(c)} />);
    fireEvent.click(button('inspector-tab-speed'));
    fireEvent.click(button('inspector-speed-preset-2'));
    expect(commands.at(-1)?.label).toContain('Speed');
    const next = project();
    commands.at(-1)?.recipe(next as never);
    expect((next.job.timeline.tracks[0].clips[0] as { speed?: number }).speed).toBe(2);
  });

  test('the colour panel sends the whole grade, and the LUT row asks for the picker', () => {
    const commands: InspectorCommand[] = [];
    const pick = vi.fn();
    render(
      <Inspector job={job()} target={CLIP} onCommand={(c) => commands.push(c)} onPickLut={pick} />,
    );
    fireEvent.click(button('inspector-tab-colour'));
    fireEvent.change(input('inspector-colour-contrast'), { target: { value: '1.5' } });
    expect(commands.at(-1)?.label).toContain('Grade');
    const next = project();
    commands.at(-1)?.recipe(next as never);
    expect(
      (next.job.timeline.tracks[0].clips[0] as { colour?: Record<string, unknown> }).colour,
    ).toMatchObject({ contrast: 1.5 });
    fireEvent.click(button('inspector-colour-lut-import'));
    expect(pick).toHaveBeenCalledTimes(1);
  });
});

describe('the grade scope (P44D)', () => {
  const jobWithGrades = () => {
    const j = job();
    j.timeline.tracks[0].clips[0] = {
      ...j.timeline.tracks[0].clips[0],
      colour: { saturation: 0.5 },
    } as (typeof j.timeline.tracks)[0]['clips'][0];
    return { ...j, colour: { saturation: 1.5, preset: 'warm' } };
  };

  test('the panel edits the clip grade by default and the film grade when switched', () => {
    const commands: InspectorCommand[] = [];
    const project = { job: jobWithGrades() };
    render(<Inspector job={project.job} target={CLIP} onCommand={(c) => commands.push(c)} />);
    fireEvent.click(button('inspector-tab-colour'));
    const scope = screen.getByTestId('inspector-colour-scope') as HTMLSelectElement;
    expect(scope.value).toBe('clip');
    // The clip's own grade is what the sliders show.
    expect(input('inspector-colour-saturation').value).toBe('0.5');
    fireEvent.change(input('inspector-colour-contrast'), { target: { value: '1.4' } });
    const clipCmd = commands.at(-1) as InspectorCommand;
    clipCmd.recipe(project as never);
    expect((project.job.timeline.tracks[0].clips[0] as { colour?: Record<string, unknown> }).colour).toMatchObject({
      contrast: 1.4,
    });
    expect(project.job.colour).toEqual({ saturation: 1.5, preset: 'warm' });

    // Switch to the whole film: the sliders read the job grade, and an edit writes job.colour, not the clip.
    fireEvent.change(scope, { target: { value: 'global' } });
    expect(input('inspector-colour-saturation').value).toBe('1.5');
    fireEvent.change(input('inspector-colour-brightness'), { target: { value: '0.2' } });
    const filmCmd = commands.at(-1) as InspectorCommand;
    filmCmd.recipe(project as never);
    expect(project.job.colour).toMatchObject({ brightness: 0.2, saturation: 1.5, preset: 'warm' });
    expect((project.job.timeline.tracks[0].clips[0] as { colour?: Record<string, unknown> }).colour).not.toHaveProperty(
      'brightness',
    );
  });

  test('the LUT import knows which grade it is importing into', () => {
    const pick = vi.fn();
    render(<Inspector job={jobWithGrades()} target={CLIP} onCommand={() => {}} onPickLut={pick} />);
    fireEvent.click(button('inspector-tab-colour'));
    fireEvent.click(button('inspector-colour-lut-import'));
    expect(pick).toHaveBeenLastCalledWith('clip');
    fireEvent.change(screen.getByTestId('inspector-colour-scope'), { target: { value: 'global' } });
    fireEvent.click(button('inspector-colour-lut-import'));
    expect(pick).toHaveBeenLastCalledWith('global');
  });
});

describe('a selected item', () => {
  test('the keyframe editor starts on the item tab and adds a point', () => {
    const commands: InspectorCommand[] = [];
    render(<Inspector job={job()} target={ITEM} onCommand={(c) => commands.push(c)} />);
    expect(screen.getByTestId('inspector-keyframes')).toBeTruthy();
    fireEvent.click(button('inspector-keyframe-add'));
    expect(commands).toHaveLength(1);
    const next = project();
    commands[0].recipe(next as never);
    const written = next.job.texts[0].keyframes as Array<{ prop: string; points: Array<{ t: number }> }>;
    expect(written[0].prop).toBe('x');
    expect(written[0].points).toHaveLength(2);
  });

  test('clearing the keyframes emits an empty set, and the command removes the job key', () => {
    const commands: InspectorCommand[] = [];
    render(<Inspector job={job()} target={ITEM} onCommand={(c) => commands.push(c)} />);
    fireEvent.click(button('inspector-keyframe-clear'));
    const next = project();
    commands.at(-1)?.recipe(next as never);
    expect(next.job.texts[0].keyframes).toBeUndefined();
  });

  test('the curve is drawn from the stored points, and a click on it adds one', () => {
    const commands: InspectorCommand[] = [];
    render(<Inspector job={job()} target={ITEM} onCommand={(c) => commands.push(c)} />);
    expect(screen.getByTestId('inspector-keyframe-point-0')).toBeTruthy();
    const curve = screen.getByTestId('inspector-keyframe-curve');
    // jsdom has no layout: give the SVG a real box so the click maps to a time and a value.
    curve.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 260, height: 96, right: 260, bottom: 96, x: 0, y: 0 }) as DOMRect;
    fireEvent.click(curve, { clientX: 130, clientY: 48 });
    expect(commands).toHaveLength(1);
  });
});

describe('the app wiring (P44B)', () => {
  test('the inspector follows the timeline selection and offers only items in its own list', () => {
    projectStore.setState({
      folder: 'C:/p',
      history: createHistory({ version: 1, job: job(), ui: {}, media: [] }),
      media: [],
      warnings: [],
      recovery: null,
      dirty: false,
      error: null,
    });
    selectionStore.getState().clear();
    render(<InspectorConnected />);
    // Nothing selected on the timeline yet: the panel says so, and the list offers the text item only.
    expect(screen.getByTestId('inspector').textContent).toContain('Select a clip');
    const picker = screen.getByTestId('inspector-target') as HTMLSelectElement;
    const values = Array.from(picker.options).map((o) => o.value);
    expect(values).toEqual(['', 'item:texts:0']);

    // The timeline selects clip a -> the clip panels appear with no further interaction.
    act(() => {
      selectionStore.getState().select(['a']);
    });
    expect(screen.getByTestId('inspector-transitions')).toBeTruthy();
    expect(screen.getByTestId('inspector-tab-speed')).toBeTruthy();

    // Picking the text in the list switches the inspector to the keyframe editor.
    fireEvent.change(picker, { target: { value: 'item:texts:0' } });
    expect(screen.getByTestId('inspector-keyframes')).toBeTruthy();

    selectionStore.getState().clear();
    projectStore.setState({ folder: null, history: null });
  });
});

describe('the preview banner', () => {
  test('a clip tab flags the approximation and asks for the frame at the clip start', () => {
    const frame = vi.fn();
    render(
      <Inspector job={job()} target={CLIP} onCommand={() => {}} onAccurateFrame={frame} />,
    );
    expect(screen.getByTestId('inspector-preview-note').textContent).toContain('approximates');
    fireEvent.click(button('inspector-accurate-frame'));
    expect(frame).toHaveBeenCalledWith(2);
  });

  test('a selected transition asks for its composed midpoint, not the clip start', () => {
    const frame = vi.fn();
    const next = job();
    Object.assign(next.timeline.tracks[0].clips[0], { transitions: { out: { type: 'fade', duration: 1 } } });
    render(<Inspector job={next} target={CLIP} onCommand={() => {}} onAccurateFrame={frame} />);
    fireEvent.click(button('inspector-accurate-frame'));
    expect(frame).toHaveBeenCalledWith(5.5);
  });

  test('the keyframe tab describes its preview and disables the button without an engine', () => {
    render(<Inspector job={job()} target={ITEM} onCommand={() => {}} />);
    expect(screen.getByTestId('inspector-preview-note').textContent).toContain('The preview applies these keyframes');
    expect(button('inspector-accurate-frame').disabled).toBe(true);
  });

  test('an accurate frame is shown once the engine answers', () => {
    render(
      <Inspector
        job={job()}
        target={CLIP}
        onCommand={() => {}}
        onAccurateFrame={() => {}}
        still={{ status: 'ready', url: 'file:///tmp/still.png' }}
      />,
    );
    expect(screen.getByTestId('inspector-accurate-image').getAttribute('src')).toBe('file:///tmp/still.png');
  });

  test('the flags are consistent: only keyframes are exact in the live preview', () => {
    expect(needsAccurateFrame('keyframes')).toBe(false);
    expect(needsAccurateFrame('transition')).toBe(true);
    expect(needsAccurateFrame('lut')).toBe(true);
    expect(PREVIEW_NOTES.keyframes.source).toBe('ts');
    expect(PREVIEW_NOTES.colour.source).toBe('engine-still');
  });

  test('no selection says so instead of rendering a panel', () => {
    render(<Inspector job={job()} target={null} onCommand={() => {}} />);
    expect(screen.getByTestId('inspector').textContent).toContain('Select a clip');
  });
});

test('the connected inspector imports a portable film LUT and undo removes its reference', async () => {
  const originalApi = window.mantegleProject;
  const saved = projectStore.getState();
  const folder = 'C:/demo.mtproj';
  const path = 'luts/00000000-0000-4000-8000-000000000000.cube';
  const invoke = vi.fn().mockResolvedValue({ ok: true, result: { path } });
  try {
    window.mantegleProject = { invoke };
    projectStore.setState({ folder, history: createHistory({ version: 1, job: job(), ui: {}, media: [] }) });
    selectionStore.getState().select(['a']);
    render(<InspectorConnected />);
    fireEvent.click(button('inspector-tab-colour'));
    fireEvent.change(screen.getByTestId('inspector-colour-scope'), { target: { value: 'global' } });
    await act(async () => fireEvent.click(button('inspector-colour-lut-import')));
    expect(invoke).toHaveBeenCalledWith('importLut', { folder });
    expect(input('inspector-colour-lut').value).toBe(path);
    const clip = projectStore.getState().history?.present.job.timeline as ReturnType<typeof job>['timeline'];
    expect(clip.tracks[0].clips[0]).not.toHaveProperty('colour');
    act(() => projectStore.getState().undo());
    expect(input('inspector-colour-lut').value).toBe('');
  } finally {
    cleanup();
    projectStore.getState().dispose();
    projectStore.setState(saved);
    selectionStore.getState().clear();
    window.mantegleProject = originalApi;
  }
});


describe('the stabilisation setting', () => {
  test('blocks enabling with missing filters and lets a saved enabled setting be cleared', () => {
    const commands: InspectorCommand[] = [];
    const view = render(<Inspector job={job()} target={CLIP} onCommand={(c) => commands.push(c)} stabilisationStatus="filtersMissing" />);
    fireEvent.click(button('inspector-tab-speed'));
    expect(input('inspector-stabilise').disabled).toBe(true);
    expect(screen.getByText(/renders unstabilised on this machine/)).toBeTruthy();
    const saved = project();
    Object.assign(saved.job.timeline.tracks[0].clips[0], { stabilise: true });
    view.rerender(<Inspector job={saved.job} target={CLIP} onCommand={(c) => commands.push(c)} stabilisationStatus="filtersMissing" />);
    expect(input('inspector-stabilise').checked).toBe(true);
    fireEvent.click(input('inspector-stabilise'));
    expect(commands).toHaveLength(1);
    commands[0].recipe(saved as never);
    expect(saved.job.timeline.tracks[0].clips[0]).not.toHaveProperty('stabilise');
  });

  test('uses the sidecar check and saves the actual clip setting when supported', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, result: { available: true, reason: null } });
    Object.defineProperty(window, 'mantegle', { value: { rpc: { invoke } }, configurable: true });
    projectStore.setState({ folder: null, history: createHistory({ version: 1, job: job(), ui: {}, media: [] }) });
    selectionStore.getState().select(['a']);
    try {
      render(<InspectorConnected />);
      fireEvent.click(button('inspector-tab-speed'));
      await waitFor(() => expect(input('inspector-stabilise').disabled).toBe(false));
      expect(invoke).toHaveBeenCalledWith('probe_stabilisation');
      fireEvent.click(input('inspector-stabilise'));
      expect(input('inspector-stabilise').checked).toBe(true);
      act(() => projectStore.getState().undo());
      expect(input('inspector-stabilise').checked).toBe(false);
    } finally {
      cleanup();
      Reflect.deleteProperty(window, 'mantegle');
      selectionStore.getState().clear();
      projectStore.setState({ folder: null, history: null });
    }
  });
});
