// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { produce } from 'immer';
import '../src/i18n';
import { CaptionsPanel } from './CaptionsPanel';
import type { CaptionsPanelProps, ManifestLike } from './CaptionsPanel';

afterEach(cleanup);

const SRT =
  '1\n00:00:00,000 --> 00:00:02,000\nمرحبا *بالعالم*\n\n2\n00:00:02,000 --> 00:00:04,000\nHello world\n';
const MANIFEST: ManifestLike = {
  groups: [
    { scope: 'job', fields: [{ path: 'captions[].srt', type: 'media', default: '' }] },
    {
      scope: 'job',
      fields: [
        { path: 'captions[].keywords', type: 'text', label_en: 'Highlight words', default: '' },
      ],
    },
    { scope: 'template', fields: [{ path: 'frame.on', type: 'bool', default: false }] },
  ],
};

interface Proj {
  job: { template_id: number; captions: { srt: string; keywords: string }[] };
}

function setup() {
  const first: Proj = { job: { template_id: 5, captions: [{ srt: '/p/a.srt', keywords: '' }] } };
  const box = { v: first };
  const edit = (recipe: (d: unknown) => void): void => {
    box.v = produce(box.v, recipe as never);
  };
  const writeText = vi.fn(async (path: string, text: string) => {
    void path;
    void text;
  });
  const onApplied = vi.fn();
  render(
    <CaptionsPanel
      project={{ job: first.job, folder: '/proj' }}
      edit={edit as unknown as CaptionsPanelProps['edit']}
      io={{ readText: async () => SRT, writeText }}
      loadManifest={async () => MANIFEST}
      confirm={() => true}
      onApplied={onApplied}
    />,
  );
  return { box, writeText, onApplied };
}

const val = (id: string): string => (screen.getByTestId(id) as HTMLInputElement).value;
const loaded = async (): Promise<void> => {
  await screen.findByTestId('captions-row-1');
};

describe('CaptionsPanel', () => {
  it('edits the correct cue (text and time)', async () => {
    setup();
    await loaded();
    fireEvent.change(screen.getByTestId('captions-text-1'), { target: { value: 'Bye' } });
    expect(val('captions-text-1')).toBe('Bye');
    expect(val('captions-text-0')).toBe('مرحبا *بالعالم*');
    fireEvent.change(screen.getByTestId('captions-start-1'), { target: { value: '00:00:02,500' } });
    fireEvent.blur(screen.getByTestId('captions-start-1'));
    expect(val('captions-start-1')).toBe('00:00:02,500');
    expect(val('captions-start-0')).toBe('00:00:00,000');
  });

  it('splits, merges, adds and deletes', async () => {
    setup();
    await loaded();
    fireEvent.click(screen.getByTestId('captions-split-0'));
    expect(screen.getAllByTestId(/^captions-row-/)).toHaveLength(3);
    fireEvent.click(screen.getByTestId('captions-check-0'));
    fireEvent.click(screen.getByTestId('captions-check-1'));
    fireEvent.click(screen.getByTestId('captions-merge'));
    expect(screen.getAllByTestId(/^captions-row-/)).toHaveLength(2);
    expect(val('captions-text-0')).toBe('مرحبا *بالعالم*');
    fireEvent.click(screen.getByTestId('captions-add'));
    expect(screen.getAllByTestId(/^captions-row-/)).toHaveLength(3);
    fireEvent.click(screen.getByTestId('captions-delete-2'));
    expect(screen.getAllByTestId(/^captions-row-/)).toHaveLength(2);
  });

  it('flags overlaps but not shared boundaries', async () => {
    setup();
    await loaded();
    expect(screen.queryAllByTestId('captions-issue-overlap')).toHaveLength(0);
    fireEvent.change(screen.getByTestId('captions-start-1'), { target: { value: '00:00:01,000' } });
    fireEvent.blur(screen.getByTestId('captions-start-1'));
    expect(screen.getAllByTestId('captions-issue-overlap')).toHaveLength(1);
  });

  it('imports an SRT file over pending edits', async () => {
    setup();
    await loaded();
    fireEvent.change(screen.getByTestId('captions-text-1'), { target: { value: 'Bye' } });
    const bytes = new TextEncoder().encode('1\n00:00:01,000 --> 00:00:03,000\nFresh start\n');
    const file = new File([bytes], 'new.srt', { type: 'text/plain' });
    if (typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== 'function') {
      // older jsdom: Blob.arrayBuffer is missing, polyfilled for this test only
      Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
    }
    fireEvent.change(screen.getByTestId('captions-import-input'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getAllByTestId(/^captions-row-/)).toHaveLength(1));
    expect(val('captions-text-0')).toBe('Fresh start');
    expect(val('captions-start-0')).toBe('00:00:01,000');
  });

  it('previews Arabic as RTL and switches to LTR', async () => {
    setup();
    await loaded();
    const preview = screen.getByTestId('captions-preview');
    expect(preview.getAttribute('dir')).toBe('rtl');
    fireEvent.focus(screen.getByTestId('captions-text-1'));
    await waitFor(() => expect(preview.getAttribute('dir')).toBe('ltr'));
  });

  it('toggles keyword markup from the word chips', async () => {
    setup();
    await loaded();
    fireEvent.focus(screen.getByTestId('captions-text-1'));
    fireEvent.click(await screen.findByTestId('captions-chip-0'));
    expect(val('captions-text-1')).toBe('*Hello* world');
  });

  it('exposes only manifest-supported style options and writes them to the cfg', async () => {
    const { box } = setup();
    await screen.findByTestId('captions-style-keywords');
    expect(screen.queryAllByTestId(/^captions-style-/)).toHaveLength(1);
    fireEvent.change(screen.getByTestId('captions-style-keywords'), {
      target: { value: 'Flutter' },
    });
    expect(box.v.job.captions[0]?.keywords).toBe('Flutter');
  });

  it('applies to the project and refreshes the preview', async () => {
    const { box, writeText, onApplied } = setup();
    await loaded();
    fireEvent.click(screen.getByTestId('captions-apply'));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    const [path, text] = writeText.mock.calls[0] ?? ['', ''];
    expect(path).toMatch(/^\/proj\/captions\/a\.edit-[0-9a-z]+\.srt$/);
    expect(text).toContain('00:00:02,000 --> 00:00:04,000');
    expect(box.v.job.captions[0]?.srt).toBe(path);
  });

  it('does not apply while validation errors exist', async () => {
    const { writeText, onApplied } = setup();
    await loaded();
    fireEvent.change(screen.getByTestId('captions-end-0'), { target: { value: '00:00:00,000' } });
    fireEvent.blur(screen.getByTestId('captions-end-0'));
    fireEvent.click(screen.getByTestId('captions-apply'));
    expect(screen.getByTestId('captions-status')).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
    expect(onApplied).not.toHaveBeenCalled();
  });
});
