import { describe, expect, it } from 'vitest';
import type { BrandKit } from '../../shared/ipc';
import {
  EMPTY_BRAND,
  brandFromKit,
  brandPath,
  brandProblems,
  brandSummary,
  isHexColour,
  joinPath,
  kitFromForm,
  packExportPath,
  packFolder,
  packSlug,
} from './brandModel';

const KIT: BrandKit = {
  format: 'mtbrand',
  format_version: 1,
  name: 'Ahmed',
  role: 'Developer',
  tagline: 'I build things',
  colours: { accent: '#F56D1F', background: '#101820' },
  fonts: { heading: 'Cairo-Bold.ttf' },
  logo: 'logo.png',
};

describe('brand kit form', () => {
  it('reads a kit into the form and writes it back unchanged', () => {
    const form = brandFromKit(KIT);
    expect(form.accent).toBe('#F56D1F');
    expect(form.headingFont).toBe('Cairo-Bold.ttf');
    expect(kitFromForm(form)).toEqual(KIT);
  });

  it('leaves empty fields out instead of writing blanks', () => {
    const kit = kitFromForm({ ...EMPTY_BRAND, name: '  Ahmed ', role: '   ', accent: ' ' });
    expect(kit).toEqual({ format: 'mtbrand', format_version: 1, name: 'Ahmed' });
  });

  it('treats a missing kit as an empty form', () => {
    expect(brandFromKit(null)).toEqual(EMPTY_BRAND);
  });
});

describe('what the engine would refuse', () => {
  it('accepts the hex forms the engine accepts', () => {
    for (const value of ['#F56D1F', '#f56d1f', 'F56D1F', '#f56']) expect(isHexColour(value)).toBe(true);
    for (const value of ['orange', '#GGGGGG', '#12345', '']) expect(isHexColour(value)).toBe(false);
  });

  it('names a missing name and a colour that is not hex', () => {
    expect(brandProblems(EMPTY_BRAND)).toEqual(['a brand kit needs a name']);
    expect(brandProblems({ ...EMPTY_BRAND, name: 'A', accent: 'orange' })).toEqual([
      'accent must be a hex colour like #F56D1F',
    ]);
    expect(brandProblems(brandFromKit(KIT))).toEqual([]);
  });
});

describe('the answer a person reads', () => {
  it('says what landed and what this template has no field for', () => {
    const line = brandSummary(
      [{ token: 'name', path: 'nameplate.name', value: 'Ahmed', scope: 'template' }],
      ['accent', 'tagline'],
    );
    expect(line).toBe('Placed name on nameplate.name. This template has no field for accent, tagline.');
  });

  it('is honest when a template takes nothing', () => {
    expect(brandSummary([], [])).toBe('This template took nothing from the brand kit.');
  });
});

describe('paths', () => {
  it('keeps a Windows project folder a Windows path', () => {
    expect(joinPath('C:\\Users\\ahmed\\My Project', 'packs', 'orange')).toBe(
      'C:\\Users\\ahmed\\My Project\\packs\\orange',
    );
    expect(joinPath('/home/ahmed/project/', 'packs')).toBe('/home/ahmed/project/packs');
  });

  it('makes a name that is safe as a folder on Windows', () => {
    expect(packSlug('Orange Pack')).toBe('Orange Pack');
    expect(packSlug('a/b:c*?"<>|')).toBe('a-b-c-');
    expect(packSlug('   ')).toBe('brand');
  });

  it('puts packs, brand kits and exports under the project', () => {
    expect(packFolder('/p', 'Orange Pack')).toBe('/p/packs/Orange Pack');
    expect(brandPath('/p', 'Ahmed')).toBe('/p/brands/Ahmed.mtbrand');
    expect(packExportPath('/p', 'Orange Pack', 2)).toBe('/p/packs/Orange Pack-v2.mtpack');
  });
});
