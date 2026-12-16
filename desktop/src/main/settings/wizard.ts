// The first-run wizard's logic (P53). The checks themselves belong to the main process; this file decides what a result
// means and what the wizard says about it, so the wording and the "is this machine ready" rule are testable on their own.

export type CheckId = 'ffmpeg' | 'fonts' | 'raqm' | 'models';

export interface CheckResult {
  id: CheckId;
  ok: boolean;
  /** What was found, in the words the wizard shows (a version, a folder, or the reason it failed). */
  detail: string;
}

export interface WizardInput {
  /** ffmpeg exists and runs; `detail` is its version line. */
  ffmpeg: { ok: boolean; detail: string };
  /** The fonts folder has at least one usable font. */
  fonts: { ok: boolean; detail: string };
  /** Pillow was built with raqm (Arabic shaping). */
  raqm: { ok: boolean; detail: string };
  /** The AI models folder: `count` installed, `missing` names the ones a transcript needs. */
  models: { installed: number; missing: string[]; dir: string };
}

export const CHECK_TITLES: Record<CheckId, string> = {
  ffmpeg: 'ffmpeg',
  fonts: 'Fonts',
  raqm: 'Arabic text shaping (raqm)',
  models: 'AI models',
};

/** The four checks, in the order the wizard lists them. Models are a note, not a failure: captions work without them. */
export function wizardChecks(input: WizardInput): CheckResult[] {
  return [
    { id: 'ffmpeg', ok: input.ffmpeg.ok, detail: input.ffmpeg.detail },
    { id: 'fonts', ok: input.fonts.ok, detail: input.fonts.detail },
    { id: 'raqm', ok: input.raqm.ok, detail: input.raqm.detail },
    {
      id: 'models',
      ok: input.models.installed > 0,
      detail:
        input.models.installed > 0
          ? `${input.models.installed} model(s) in ${input.models.dir}`
          : `none yet in ${input.models.dir}${input.models.missing.length ? ` (${input.models.missing.join(', ')} can be downloaded later)` : ''}`,
    },
  ];
}

/** ffmpeg and fonts stop the app being useful; raqm and models are reported and left to the user. */
export const BLOCKING: readonly CheckId[] = ['ffmpeg', 'fonts'] as const;

export function blockingFailures(checks: CheckResult[]): CheckResult[] {
  return checks.filter((check) => !check.ok && BLOCKING.includes(check.id));
}

export function wizardReady(checks: CheckResult[]): boolean {
  return blockingFailures(checks).length === 0;
}

/** One line for the wizard's footer. */
export function wizardSummary(checks: CheckResult[]): string {
  const blocking = blockingFailures(checks);
  if (blocking.length) {
    return `Not ready: ${blocking.map((check) => CHECK_TITLES[check.id]).join(' and ')} need attention.`;
  }
  const notes = checks.filter((check) => !check.ok);
  if (notes.length) {
    return `Ready. Worth knowing: ${notes.map((check) => CHECK_TITLES[check.id]).join(', ')} not set up yet.`;
  }
  return 'Ready. Everything this app needs is here.';
}
