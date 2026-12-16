// The first-run checks, as the renderer sees them. Same rules as `main/settings/wizard.ts`; kept here so the panel does not
// reach into the main process for a function that is only about words.

export type CheckId = 'ffmpeg' | 'fonts' | 'raqm' | 'models';

export interface CheckResult {
  id: CheckId;
  ok: boolean;
  detail: string;
}

export interface WizardInput {
  ffmpeg: { ok: boolean; detail: string };
  fonts: { ok: boolean; detail: string };
  raqm: { ok: boolean; detail: string };
  models: { installed: number; missing: string[]; dir: string };
}

export const CHECK_TITLES: Record<CheckId, string> = {
  ffmpeg: 'ffmpeg',
  fonts: 'Fonts',
  raqm: 'Arabic text shaping (raqm)',
  models: 'AI models',
};

export const BLOCKING: readonly CheckId[] = ['ffmpeg', 'fonts'] as const;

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

export function blockingFailures(checks: CheckResult[]): CheckResult[] {
  return checks.filter((check) => !check.ok && BLOCKING.includes(check.id));
}

export function wizardReady(checks: CheckResult[]): boolean {
  return blockingFailures(checks).length === 0;
}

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
