// The first-run wizard (P53): four checks, said plainly, and a button that says they have been seen.
//
// ffmpeg and fonts decide whether this app can render at all, so they block; raqm and the AI models are reported and left to
// the person, because captions work without them and the models can be downloaded later.
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { CHECK_TITLES, wizardChecks, wizardReady, wizardSummary } from './wizardChecks';
import type { CheckResult, WizardInput } from './wizardChecks';

type Outcome<T> = { ok: true; result: T } | { ok: false; error: { code: string; message: string } };

export interface WizardBridge {
  hello(): Promise<Outcome<{ ffmpeg_path?: string | null; ffprobe_path?: string | null; raqm?: boolean; arabic_mode?: string }>>;
  fonts(): Promise<Outcome<{ fonts: unknown[] }>>;
  models(): Promise<Outcome<{ models: { name: string; installed: boolean }[]; models_dir: string }>>;
}

const notAvailable = { ok: false as const, error: { code: 'NO_BRIDGE', message: 'the app bridge is not available' } };

export const defaultWizardBridge: WizardBridge = {
  hello: () => window.mantegle?.rpc.invoke('hello') ?? Promise.resolve(notAvailable),
  fonts: () => window.mantegle?.rpc.invoke('list_fonts') ?? Promise.resolve(notAvailable),
  models: () => window.mantegle?.rpc.invoke('list_models', {}) ?? Promise.resolve(notAvailable),
};

export function FirstRunWizard({
  bridge = defaultWizardBridge,
  onDone,
  style,
}: {
  bridge?: WizardBridge;
  /** Called when the person says they have seen it; the settings are saved with `firstRunDone`. */
  onDone?: () => void;
  style?: CSSProperties;
}): JSX.Element {
  const [checks, setChecks] = useState<CheckResult[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      let hello: Awaited<ReturnType<WizardBridge['hello']>>;
      let fonts: Awaited<ReturnType<WizardBridge['fonts']>>;
      let models: Awaited<ReturnType<WizardBridge['models']>>;
      try {
        [hello, fonts, models] = await Promise.all([bridge.hello(), bridge.fonts(), bridge.models()]);
      } catch (error) {
        // A bridge that throws is a machine that could not be checked, not a crash in the panel.
        if (live) setFailure(error instanceof Error ? error.message : String(error));
        return;
      }
      if (!live) return;
      if (!hello.ok || !fonts.ok || !models.ok) {
        const first = !hello.ok ? hello : !fonts.ok ? fonts : models;
        setFailure(!first.ok ? `${first.error.code}: ${first.error.message}` : 'the checks could not run');
        return;
      }
      const installed = models.result.models.filter((model) => model.installed);
      const input: WizardInput = {
        ffmpeg: {
          ok: Boolean(hello.result.ffmpeg_path && hello.result.ffprobe_path),
          detail: hello.result.ffmpeg_path ?? 'ffmpeg was not found',
        },
        fonts: { ok: fonts.result.fonts.length > 0, detail: `${fonts.result.fonts.length} font(s) found` },
        raqm: {
          ok: Boolean(hello.result.raqm),
          detail: hello.result.raqm
            ? 'Arabic text is shaped by raqm'
            : `shaping falls back to ${hello.result.arabic_mode ?? 'reshape'}`,
        },
        models: {
          installed: installed.length,
          missing: models.result.models.filter((model) => !model.installed).map((model) => model.name),
          dir: models.result.models_dir,
        },
      };
      setChecks(wizardChecks(input));
    })();
    return () => {
      live = false;
    };
  }, [bridge]);

  return (
    <section aria-label="first run" data-testid="first-run-wizard" style={{ display: 'flex', flexDirection: 'column', gap: 4, ...style }}>
      <strong>First run</strong>
      {!checks && !failure && <p role="status">Checking this machine...</p>}
      {failure && <p role="alert">{failure}</p>}
      {checks && (
        <>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {checks.map((check) => (
              <li key={check.id}>
                {CHECK_TITLES[check.id]}: {check.ok ? 'ok' : 'not set up'} - {check.detail}
              </li>
            ))}
          </ul>
          <p role="status">{wizardSummary(checks)}</p>
          <div>
            <button type="button" onClick={() => onDone?.()} disabled={!wizardReady(checks)}>
              Done, do not show this again
            </button>
          </div>
        </>
      )}
    </section>
  );
}
