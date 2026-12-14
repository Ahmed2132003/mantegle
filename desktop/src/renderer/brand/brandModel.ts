// The shape a brand kit takes in the panel and on disk (P52). Pure functions: the panel keeps no rules of its own.
import type { BrandKit, BrandPlacement } from '../../shared/ipc';

export interface BrandForm {
  name: string;
  role: string;
  tagline: string;
  accent: string;
  background: string;
  text: string;
  headingFont: string;
  bodyFont: string;
  logo: string;
}

export const EMPTY_BRAND: BrandForm = {
  name: '',
  role: '',
  tagline: '',
  accent: '',
  background: '',
  text: '',
  headingFont: '',
  bodyFont: '',
  logo: '',
};

/** A brand kit file -> the form. A kit saved before a field existed simply leaves it empty. */
export function brandFromKit(kit: BrandKit | null | undefined): BrandForm {
  if (!kit) return { ...EMPTY_BRAND };
  const colours = kit.colours ?? {};
  const fonts = kit.fonts ?? {};
  return {
    name: kit.name ?? '',
    role: kit.role ?? '',
    tagline: kit.tagline ?? '',
    accent: colours['accent'] ?? '',
    background: colours['background'] ?? '',
    text: colours['text'] ?? '',
    headingFont: fonts['heading'] ?? '',
    bodyFont: fonts['body'] ?? '',
    logo: kit.logo ?? '',
  };
}

/** The form -> a brand kit file. Empty fields are left out, so the engine reports them as absent rather than blank. */
export function kitFromForm(form: BrandForm): BrandKit {
  const colours: Record<string, string> = {};
  const fonts: Record<string, string> = {};
  for (const key of ['accent', 'background', 'text'] as const) {
    const value = form[key].trim();
    if (value) colours[key] = value;
  }
  for (const [role, value] of [
    ['heading', form.headingFont.trim()],
    ['body', form.bodyFont.trim()],
  ] as const) {
    if (value) fonts[role] = value;
  }
  const kit: BrandKit = { format: 'mtbrand', format_version: 1, name: form.name.trim() };
  if (form.role.trim()) kit.role = form.role.trim();
  if (form.tagline.trim()) kit.tagline = form.tagline.trim();
  if (Object.keys(colours).length) kit.colours = colours;
  if (Object.keys(fonts).length) kit.fonts = fonts;
  if (form.logo.trim()) kit.logo = form.logo.trim();
  return kit;
}

/** `#F56D1F`, `#f56`, `F56D1F` - the engine's own rule (a 3 or 6 digit hex, with or without the hash). */
export function isHexColour(value: string): boolean {
  return /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(value.trim());
}

/** What stops this form being a brand kit, in the order the engine would refuse it. */
export function brandProblems(form: BrandForm): string[] {
  const problems: string[] = [];
  if (!form.name.trim()) problems.push('a brand kit needs a name');
  for (const key of ['accent', 'background', 'text'] as const) {
    const value = form[key].trim();
    if (value && !isHexColour(value)) problems.push(`${key} must be a hex colour like #F56D1F`);
  }
  return problems;
}

/** What the engine placed, and what the template had no field for - one line a person can read. */
export function brandSummary(applied: BrandPlacement[], skipped: string[]): string {
  const parts: string[] = [];
  if (applied.length) {
    parts.push(`Placed ${applied.map((item) => `${item.token} on ${item.path}`).join(', ')}.`);
  }
  if (skipped.length) {
    parts.push(`This template has no field for ${skipped.join(', ')}.`);
  }
  if (!parts.length) parts.push('This template took nothing from the brand kit.');
  return parts.join(' ');
}

/** A name that is safe as a file or folder name on Windows and every other platform. */
export function packSlug(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/, '')
    .replace(/-+/g, '-')
    .trim();
  return cleaned || 'brand';
}

/** Joins with the separator the project folder already uses, so a Windows path stays a Windows path. */
export function joinPath(base: string, ...parts: string[]): string {
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const trimmed = base.replace(/[\\/]+$/, '');
  return [trimmed, ...parts].join(sep);
}

/** Where an installed pack lives: `<project>/packs/<slug>`. */
export function packFolder(folder: string, name: string): string {
  return joinPath(folder, 'packs', packSlug(name));
}

/** Where a brand kit is saved: `<project>/brands/<slug>.mtbrand`. */
export function brandPath(folder: string, name: string): string {
  return joinPath(folder, 'brands', `${packSlug(name)}.mtbrand`);
}

/** Where an exported pack is written: `<project>/packs/<slug>-v<version>.mtpack`. */
export function packExportPath(folder: string, name: string, version: number): string {
  return joinPath(folder, 'packs', `${packSlug(name)}-v${version}.mtpack`);
}
