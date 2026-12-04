import { describe, expect, it } from 'vitest';
import { initialWizardState, wizardReducer } from './wizardMachine';
import type { WizardEvent, WizardResult, WizardState } from './wizardMachine';

const RESULT: WizardResult = {
  wordsPath: '/c/words.json',
  srtPath: '/c/t.srt',
  language: 'ar',
  duration: 3,
  model: 'base',
  nWords: 7,
};
const run = (events: WizardEvent[], from: WizardState = initialWizardState()): WizardState =>
  events.reduce((s, e) => wizardReducer(s, e), from);

const checking = run([{ type: 'start' }]);
const download = run([{ type: 'start' }, { type: 'modelChecked', installed: false }]);
const transcribing = run([{ type: 'start' }, { type: 'modelChecked', installed: true }]);
const review = run([{ type: 'transcribed', result: RESULT }], transcribing);
const done = run([{ type: 'applied' }], review);

describe('wizardReducer transitions', () => {
  it('starts in options with defaults', () => {
    expect(initialWizardState()).toMatchObject({
      step: 'options',
      language: 'auto',
      model: 'base',
      style: 'srt',
      progress: 0,
      result: null,
      error: null,
    });
  });

  it('sets options only in the options step (style also in review)', () => {
    const s = run([{ type: 'setOptions', language: 'ar', model: 'small', style: 'words' }]);
    expect(s).toMatchObject({ language: 'ar', model: 'small', style: 'words' });
    expect(wizardReducer(checking, { type: 'setOptions', language: 'en' })).toBe(checking);
    expect(wizardReducer(review, { type: 'setOptions', style: 'words' }).style).toBe('words');
    expect(wizardReducer(review, { type: 'setOptions', language: 'en' })).toBe(review);
  });

  it('options -> checking -> download or transcribing', () => {
    expect(checking.step).toBe('checking');
    expect(download.step).toBe('download');
    expect(transcribing.step).toBe('transcribing');
  });

  it('download -> transcribing resets progress', () => {
    const mid = wizardReducer(download, { type: 'progress', fraction: 0.8 });
    expect(mid.progress).toBe(0.8);
    const next = wizardReducer(mid, { type: 'downloaded' });
    expect(next).toMatchObject({ step: 'transcribing', progress: 0 });
  });

  it('clamps progress to 0..1 and ignores non-finite values', () => {
    expect(wizardReducer(transcribing, { type: 'progress', fraction: 3 }).progress).toBe(1);
    expect(wizardReducer(transcribing, { type: 'progress', fraction: -1 })).toBe(transcribing);
    expect(wizardReducer(transcribing, { type: 'progress', fraction: Number.NaN })).toBe(
      transcribing,
    );
  });

  it('transcribing -> review keeps the result, review -> done', () => {
    expect(review).toMatchObject({ step: 'review', progress: 1, result: RESULT });
    expect(done.step).toBe('done');
  });

  it('fail -> error, guidance only for AI_NOT_INSTALLED', () => {
    const ai = wizardReducer(transcribing, {
      type: 'fail',
      code: 'AI_NOT_INSTALLED',
      message: 'x',
    });
    expect(ai).toMatchObject({
      step: 'error',
      error: { code: 'AI_NOT_INSTALLED', guidance: true },
    });
    const other = wizardReducer(download, { type: 'fail', code: 'OFFLINE', message: 'no net' });
    expect(other.error).toEqual({ code: 'OFFLINE', message: 'no net', guidance: false });
    expect(wizardReducer(done, { type: 'fail', code: 'X', message: 'x' })).toBe(done);
  });

  it('cancel works in checking, download and transcribing only', () => {
    for (const s of [checking, download, transcribing]) {
      expect(wizardReducer(s, { type: 'cancel' }).step).toBe('cancelled');
    }
    const options = initialWizardState();
    expect(wizardReducer(options, { type: 'cancel' })).toBe(options);
    expect(wizardReducer(review, { type: 'cancel' })).toBe(review);
  });

  it('retry returns to options keeping the choices', () => {
    const chosen = run([
      { type: 'setOptions', language: 'en', model: 'small', style: 'words' },
      { type: 'start' },
      { type: 'fail', code: 'OFFLINE', message: 'no net' },
    ]);
    const back = wizardReducer(chosen, { type: 'retry' });
    expect(back).toMatchObject({
      step: 'options',
      language: 'en',
      model: 'small',
      style: 'words',
      progress: 0,
      result: null,
      error: null,
    });
    const cancelled = wizardReducer(transcribing, { type: 'cancel' });
    expect(wizardReducer(cancelled, { type: 'retry' }).step).toBe('options');
    expect(wizardReducer(done, { type: 'retry' }).step).toBe('options');
  });
});

describe('wizardReducer ignores events in the wrong step', () => {
  const ignored: [string, WizardState, WizardEvent[]][] = [
    [
      'options',
      initialWizardState(),
      [
        { type: 'modelChecked', installed: true },
        { type: 'downloaded' },
        { type: 'progress', fraction: 0.5 },
        { type: 'transcribed', result: RESULT },
        { type: 'applied' },
        { type: 'retry' },
      ],
    ],
    [
      'checking',
      checking,
      [{ type: 'start' }, { type: 'downloaded' }, { type: 'progress', fraction: 0.5 }],
    ],
    ['download', download, [{ type: 'start' }, { type: 'transcribed', result: RESULT }]],
    ['transcribing', transcribing, [{ type: 'downloaded' }, { type: 'applied' }]],
    ['review', review, [{ type: 'start' }, { type: 'progress', fraction: 0.2 }]],
    ['done', done, [{ type: 'start' }, { type: 'applied' }, { type: 'cancel' }]],
  ];
  for (const [name, state, events] of ignored) {
    it(name, () => {
      for (const e of events) expect(wizardReducer(state, e)).toBe(state);
    });
  }
});
