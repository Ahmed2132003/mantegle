// Pure state machine of the auto-captions wizard (P26). No React, no I/O: the controller feeds it events.

export const WIZARD_LANGUAGES = ['auto', 'ar', 'en'] as const;
export const WIZARD_MODELS = ['tiny', 'base', 'small', 'medium'] as const;
export const WIZARD_STYLES = ['srt', 'words'] as const;
export type WizardLanguage = (typeof WIZARD_LANGUAGES)[number];
export type WizardModel = (typeof WIZARD_MODELS)[number];
/** 'srt' = plain subtitles, 'words' = word timing (karaoke). */
export type WizardStyle = (typeof WIZARD_STYLES)[number];

export type WizardStep =
  | 'options'
  | 'checking'
  | 'download'
  | 'transcribing'
  | 'review'
  | 'done'
  | 'error'
  | 'cancelled';

export interface WizardResult {
  wordsPath: string;
  srtPath: string;
  language: string;
  duration: number;
  model: string;
  nWords: number;
}

export interface WizardError {
  code: string;
  message: string;
  /** True for AI_NOT_INSTALLED: the UI then shows the install guidance. */
  guidance: boolean;
}

export interface WizardState {
  step: WizardStep;
  language: WizardLanguage;
  model: WizardModel;
  style: WizardStyle;
  /** 0..1, meaningful in 'download' and 'transcribing'. */
  progress: number;
  result: WizardResult | null;
  error: WizardError | null;
}

export type WizardEvent =
  | { type: 'setOptions'; language?: WizardLanguage; model?: WizardModel; style?: WizardStyle }
  | { type: 'start' }
  | { type: 'modelChecked'; installed: boolean }
  | { type: 'downloaded' }
  | { type: 'progress'; fraction: number }
  | { type: 'transcribed'; result: WizardResult }
  | { type: 'applied' }
  | { type: 'fail'; code: string; message: string }
  | { type: 'cancel' }
  | { type: 'retry' };

export function initialWizardState(): WizardState {
  return {
    step: 'options',
    language: 'auto',
    model: 'base',
    style: 'srt',
    progress: 0,
    result: null,
    error: null,
  };
}

const FAILABLE: readonly WizardStep[] = [
  'options',
  'checking',
  'download',
  'transcribing',
  'review',
];
const CANCELLABLE: readonly WizardStep[] = ['checking', 'download', 'transcribing'];
const RESETTABLE: readonly WizardStep[] = ['error', 'cancelled', 'review', 'done'];

/** Events that do not fit the current step return the SAME state object. */
export function wizardReducer(state: WizardState, event: WizardEvent): WizardState {
  switch (event.type) {
    case 'setOptions':
      if (state.step === 'options') {
        return {
          ...state,
          language: event.language ?? state.language,
          model: event.model ?? state.model,
          style: event.style ?? state.style,
        };
      }
      if (state.step === 'review' && event.style !== undefined) {
        return { ...state, style: event.style };
      }
      return state;
    case 'start':
      if (state.step !== 'options') return state;
      return { ...state, step: 'checking', progress: 0, result: null, error: null };
    case 'modelChecked':
      if (state.step !== 'checking') return state;
      return { ...state, step: event.installed ? 'transcribing' : 'download', progress: 0 };
    case 'downloaded':
      if (state.step !== 'download') return state;
      return { ...state, step: 'transcribing', progress: 0 };
    case 'progress': {
      if (state.step !== 'download' && state.step !== 'transcribing') return state;
      if (!Number.isFinite(event.fraction)) return state;
      const progress = Math.min(1, Math.max(0, event.fraction));
      return progress === state.progress ? state : { ...state, progress };
    }
    case 'transcribed':
      if (state.step !== 'transcribing') return state;
      return { ...state, step: 'review', progress: 1, result: event.result };
    case 'applied':
      return state.step === 'review' ? { ...state, step: 'done' } : state;
    case 'fail':
      if (!FAILABLE.includes(state.step)) return state;
      return {
        ...state,
        step: 'error',
        error: {
          code: event.code,
          message: event.message,
          guidance: event.code === 'AI_NOT_INSTALLED',
        },
      };
    case 'cancel':
      return CANCELLABLE.includes(state.step) ? { ...state, step: 'cancelled' } : state;
    case 'retry':
      if (!RESETTABLE.includes(state.step)) return state;
      return { ...state, step: 'options', progress: 0, result: null, error: null };
  }
}
