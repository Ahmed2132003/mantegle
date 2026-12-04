// Auto-captions wizard (P26): language, model (download), transcribe, apply. Editing is the Captions panel's job.
// OFF unless enabled: see isAutoCaptionsEnabled().
import { useMemo, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { projectStore } from '../store';
import { createAutoCaptionsController } from './autoCaptions';
import type { AutoCaptionsController } from './autoCaptions';
import { WIZARD_LANGUAGES, WIZARD_MODELS, WIZARD_STYLES } from './wizardMachine';
import type { WizardLanguage, WizardStyle } from './wizardMachine';

export const AUTO_CAPTIONS_STORAGE_KEY = 'mantegle.autocaptions';

export function isAutoCaptionsEnabled(): boolean {
  try {
    return window.localStorage.getItem(AUTO_CAPTIONS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

const LANG_DEFAULT: Record<WizardLanguage, string> = {
  auto: 'Auto-detect',
  ar: 'Arabic',
  en: 'English',
};
const STYLE_DEFAULT: Record<WizardStyle, string> = {
  srt: 'Subtitles (SRT)',
  words: 'Words (karaoke)',
};
const STEP_DEFAULT: Record<string, string> = {
  options: 'Choose options',
  checking: 'Checking the model…',
  download: 'Downloading the model…',
  transcribing: 'Transcribing…',
  review: 'Review',
  done: 'Done',
  error: 'Something went wrong',
  cancelled: 'Cancelled',
};

const pick = <T extends string>(list: readonly T[], v: string): T | undefined =>
  list.find((x) => x === v);

function defaultController(): AutoCaptionsController {
  return createAutoCaptionsController({
    rpc: () => window.mantegle?.rpc,
    onEvent: () => window.mantegle?.onEvent,
    project: projectStore,
  });
}

export interface AutoCaptionsWizardProps {
  controller?: AutoCaptionsController;
  style?: CSSProperties;
  onApplied?: () => void;
}

export function AutoCaptionsWizard(props: AutoCaptionsWizardProps = {}) {
  const { t } = useTranslation();
  const ctrl = useMemo(() => props.controller ?? defaultController(), [props.controller]);
  const s = useSyncExternalStore(ctrl.subscribe, ctrl.getState);
  const busy = s.step === 'checking' || s.step === 'download' || s.step === 'transcribing';

  const errorText = (code: string, message: string): string => {
    switch (code) {
      case 'NO_PROJECT':
        return t('autoCaptions.noProject', 'Open a project first');
      case 'NO_VIDEO':
        return t('autoCaptions.noVideo', 'Import a video first');
      case 'RPC_UNAVAILABLE':
        return t('autoCaptions.noRpc', 'The engine is not available');
      case 'LEGACY_CAPTIONS':
        return t(
          'autoCaptions.legacy',
          'This project uses an older captions format that cannot be changed',
        );
      case 'MODEL_NOT_INSTALLED':
        return t(
          'autoCaptions.modelMissing',
          'The model is not installed. Go back and choose it again to download it.',
        );
      default:
        return message;
    }
  };

  const onApply = (): void => {
    if (ctrl.apply()) props.onApplied?.();
  };

  const styleSelect = (
    <label>
      {t('autoCaptions.style', 'Caption style')}{' '}
      <select
        data-testid="wizard-style"
        value={s.style}
        onChange={(e) => {
          const v = pick(WIZARD_STYLES, e.target.value);
          if (v) ctrl.setOptions({ style: v });
        }}
      >
        {WIZARD_STYLES.map((v) => (
          <option key={v} value={v}>
            {t(`autoCaptions.styles.${v}`, STYLE_DEFAULT[v])}
          </option>
        ))}
      </select>
    </label>
  );
  const retry = (
    <button type="button" data-testid="wizard-retry" onClick={() => ctrl.retry()}>
      {t('autoCaptions.retry', 'Back to options')}
    </button>
  );

  return (
    <section
      data-testid="auto-captions-wizard"
      aria-label={t('autoCaptions.title', 'Auto captions')}
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8, ...props.style }}
    >
      <h3 style={{ margin: 0 }}>{t('autoCaptions.title', 'Auto captions')}</h3>
      <div data-testid="wizard-step" data-step={s.step}>
        {t(`autoCaptions.step.${s.step}`, STEP_DEFAULT[s.step] ?? s.step)}
      </div>

      {s.step === 'options' && (
        <>
          <label>
            {t('autoCaptions.language', 'Language')}{' '}
            <select
              data-testid="wizard-language"
              value={s.language}
              onChange={(e) => {
                const v = pick(WIZARD_LANGUAGES, e.target.value);
                if (v) ctrl.setOptions({ language: v });
              }}
            >
              {WIZARD_LANGUAGES.map((v) => (
                <option key={v} value={v}>
                  {t(`autoCaptions.languages.${v}`, LANG_DEFAULT[v])}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('autoCaptions.model', 'Model')}{' '}
            <select
              data-testid="wizard-model"
              value={s.model}
              onChange={(e) => {
                const v = pick(WIZARD_MODELS, e.target.value);
                if (v) ctrl.setOptions({ model: v });
              }}
            >
              {WIZARD_MODELS.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {styleSelect}
          <button type="button" data-testid="wizard-start" onClick={() => void ctrl.start()}>
            {t('autoCaptions.start', 'Generate captions')}
          </button>
        </>
      )}

      {busy && (
        <>
          <progress
            data-testid="wizard-progress"
            aria-label={t(`autoCaptions.step.${s.step}`, STEP_DEFAULT[s.step] ?? s.step)}
            max={100}
            value={s.step === 'checking' ? undefined : Math.round(s.progress * 100)}
          />
          <button type="button" data-testid="wizard-cancel" onClick={() => void ctrl.cancel()}>
            {t('autoCaptions.cancel', 'Cancel')}
          </button>
        </>
      )}

      {s.step === 'review' && s.result && (
        <>
          <p data-testid="wizard-result">
            {t('autoCaptions.result', {
              defaultValue: '{{n}} words, language: {{language}}',
              n: s.result.nWords,
              language: s.result.language,
            })}
          </p>
          <code data-testid="wizard-srt">{s.result.srtPath}</code>
          <p>
            {t(
              'autoCaptions.reviewHint',
              'Apply the transcript, then edit it in the Captions panel.',
            )}
          </p>
          {styleSelect}
          <button type="button" data-testid="wizard-apply" onClick={onApply}>
            {t('autoCaptions.apply', 'Apply to project')}
          </button>
          {retry}
        </>
      )}

      {s.step === 'done' && (
        <>
          <p>{t('autoCaptions.done', 'Captions applied. Edit them in the Captions panel.')}</p>
          {retry}
        </>
      )}

      {s.step === 'cancelled' && (
        <>
          <p>{t('autoCaptions.cancelled', 'Captions generation was cancelled')}</p>
          {retry}
        </>
      )}

      {s.step === 'error' && s.error && (
        <>
          <div role="alert" data-testid="wizard-error" data-code={s.error.code}>
            {errorText(s.error.code, s.error.message)}
          </div>
          {s.error.guidance && (
            <p data-testid="wizard-guidance">
              {t(
                'autoCaptions.guidance',
                'The speech engine is not installed. Install it with: pip install faster-whisper, then restart the app.',
              )}
            </p>
          )}
          {retry}
        </>
      )}
    </section>
  );
}
