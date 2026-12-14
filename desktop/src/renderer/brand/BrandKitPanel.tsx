// The brand kit in the editor (P52): fill it in, save it with the project, and apply it to whatever template is open.
//
// The panel holds no engine rules. It asks the sidecar to validate and place the brand (apply_brand goes through the
// template's manifest), and shows both halves of the answer: what landed, and what this template has no field for.
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type { BrandKit, BrandPlacement } from '../../shared/ipc';
import { brandFromKit, brandPath, brandProblems, brandSummary, kitFromForm } from './brandModel';
import type { BrandForm } from './brandModel';

type Obj = Record<string, unknown>;
type Outcome<T> = { ok: true; result: T } | { ok: false; error: { code: string; message: string } };

export interface AppliedBrand {
  job: Obj;
  applied: BrandPlacement[];
  skipped: string[];
}

/** Everything the panel needs from outside, so it is testable without Electron. */
export interface BrandBridge {
  read(path: string): Promise<Outcome<{ brand: BrandKit; path: string }>>;
  apply(job: Obj, brand: BrandKit): Promise<Outcome<AppliedBrand>>;
  save(folder: string, path: string, text: string): Promise<Outcome<{ path: string }>>;
  pick(kind: 'brand' | 'image'): Promise<Outcome<string | null>>;
}

const notAvailable = { ok: false as const, error: { code: 'NO_BRIDGE', message: 'the app bridge is not available' } };

const defaultBridge: BrandBridge = {
  read: (path) => window.mantegle?.rpc.invoke('brand_read', { path }) ?? Promise.resolve(notAvailable),
  apply: (job, brand) => window.mantegle?.rpc.invoke('apply_brand', { job, brand }) ?? Promise.resolve(notAvailable),
  save: (folder, path, text) =>
    window.mantegleProject?.invoke('writeTextFile', { folder, path, text }) ?? Promise.resolve(notAvailable),
  pick: (kind) => window.mantegleProject?.invoke('pickFile', { kind }) ?? Promise.resolve(notAvailable),
};

export function BrandKitPanel({
  job,
  brand,
  folder,
  bridge = defaultBridge,
  onApplied,
  style,
}: {
  /** The job the brand is applied to (null while no project is open). */
  job: Obj | null;
  /** The brand kit the project remembers (project.json ui.brand), if any. */
  brand: BrandKit | null;
  folder: string | null;
  bridge?: BrandBridge;
  /** The new job and the kit that produced it; the project store writes both. */
  onApplied?: (job: Obj, kit: BrandKit) => void;
  style?: CSSProperties;
}): JSX.Element {
  const [form, setForm] = useState<BrandForm>(() => brandFromKit(brand));
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // A different project (or a reopened one) brings its own brand kit: follow it, not the first render.
  useEffect(() => {
    setForm(brandFromKit(brand));
    setMessage(null);
  }, [brand, folder]);

  const set = (key: keyof BrandForm) => (event: { target: { value: string } }) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  const problems = brandProblems(form);
  const kit = kitFromForm(form);
  const canApply = Boolean(job) && problems.length === 0 && !busy;

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const open = (): void => {
    void run(async () => {
      const picked = await bridge.pick('brand');
      if (!picked.ok) return setMessage({ kind: 'error', text: picked.error.message });
      if (!picked.result) return;
      const read = await bridge.read(picked.result);
      if (!read.ok) return setMessage({ kind: 'error', text: `${read.error.code}: ${read.error.message}` });
      setForm(brandFromKit(read.result.brand));
      setMessage({ kind: 'ok', text: `Loaded ${read.result.brand.name}.` });
    });
  };

  const apply = (): void => {
    if (!job) return;
    void run(async () => {
      const applied = await bridge.apply(job, kit);
      if (!applied.ok) return setMessage({ kind: 'error', text: `${applied.error.code}: ${applied.error.message}` });
      onApplied?.(applied.result.job, kit);
      setMessage({ kind: 'ok', text: brandSummary(applied.result.applied, applied.result.skipped) });
    });
  };

  const save = (): void => {
    if (!folder || !kit.name) return;
    void run(async () => {
      const path = brandPath(folder, kit.name);
      const saved = await bridge.save(folder, path, `${JSON.stringify(kit, null, 1)}\n`);
      if (!saved.ok) return setMessage({ kind: 'error', text: `${saved.error.code}: ${saved.error.message}` });
      setMessage({ kind: 'ok', text: `Saved to ${saved.result.path}` });
    });
  };

  const logo = (): void => {
    void run(async () => {
      const picked = await bridge.pick('image');
      if (!picked.ok) return setMessage({ kind: 'error', text: picked.error.message });
      if (picked.result) setForm((current) => ({ ...current, logo: picked.result ?? '' }));
    });
  };

  const field = (key: keyof BrandForm, label: string, placeholder?: string): JSX.Element => (
    <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
      <span style={{ width: 78 }}>{label}</span>
      <input
        aria-label={label}
        value={form[key]}
        placeholder={placeholder}
        onChange={set(key)}
        style={{ flex: 1, minWidth: 0 }}
      />
    </label>
  );

  return (
    <section
      aria-label="brand kit"
      data-testid="brand-kit-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, ...style }}
    >
      <strong>Brand kit</strong>
      {field('name', 'Name', 'Ahmed')}
      {field('role', 'Role', 'Developer')}
      {field('tagline', 'Tagline', 'I build things')}
      {field('accent', 'Accent', '#F56D1F')}
      {field('background', 'Background', '#101820')}
      {field('text', 'Text', '#FFFFFF')}
      {field('headingFont', 'Heading font', 'Cairo-Bold.ttf')}
      {field('bodyFont', 'Body font', 'Cairo-Regular.ttf')}
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ width: 78 }}>Logo</span>
        <input aria-label="Logo" value={form.logo} onChange={set('logo')} style={{ flex: 1, minWidth: 0 }} />
        <button type="button" onClick={logo} disabled={busy}>
          Choose...
        </button>
      </label>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" onClick={open} disabled={busy}>
          Open brand kit...
        </button>
        <button
          type="button"
          onClick={save}
          disabled={busy || !folder || !kit.name}
          title={folder ? (kit.name ? undefined : 'give the brand a name first') : 'open or save a project first'}
        >
          Save brand kit
        </button>
        <button
          type="button"
          onClick={apply}
          disabled={!canApply}
          title={
            !job
              ? 'open or save a project first'
              : problems.length
                ? problems.join('; ')
                : undefined
          }
        >
          Apply to project
        </button>
      </div>
      {problems.length > 0 && <p role="status">{problems.join('; ')}</p>}
      {busy && <p role="status">Working...</p>}
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    </section>
  );
}
