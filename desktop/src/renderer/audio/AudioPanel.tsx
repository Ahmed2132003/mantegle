// Audio panel (P34): levels, loudness, denoise, voice preset, music with ducking, sfx.
// Every change is one projectStore.edit, so undo/redo covers the whole panel.
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { Draft } from 'immer';
import type { ProjectData } from '../../shared/ipc';
import { projectStore, selectProject, useProjectStore } from '../store';
import {
  LOUDNORM_TARGETS,
  VOICE_PRESETS,
  audioSummary,
  levelRows,
  readAudio,
  writeAudio,
} from './audioModel';
import type { AudioCfg, VoicePreset } from './audioModel';

export const AUDIO_PANEL_KEY = 'mantegle.audioPanel';

/** Off by default: localStorage 'mantegle.audioPanel' = '1'. */
export function isAudioPanelEnabled(): boolean {
  try {
    return window.localStorage.getItem(AUDIO_PANEL_KEY) === '1';
  } catch {
    return false;
  }
}

export interface AudioPanelProps {
  project?: { job: Record<string, unknown> };
  edit?: (recipe: (draft: Draft<ProjectData>) => void) => void;
  style?: CSSProperties;
}

export function AudioPanel(props: AudioPanelProps = {}) {
  const { t } = useTranslation();
  const stored = useProjectStore(selectProject);
  const storedEdit = useProjectStore((s) => s.edit);
  const job = props.project ? props.project.job : (stored?.job ?? null);
  const edit = props.edit ?? storedEdit;
  const cfg = readAudio(job);

  const change = (patch: (c: AudioCfg) => AudioCfg): void => {
    if (!edit) return;
    edit((draft) => writeAudio(draft, patch(readAudio(draft.job))));
  };

  const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 };
  const labelStyle: CSSProperties = { width: 110, fontSize: 12, opacity: 0.8 };

  return (
    <section data-testid="audio-panel" style={{ padding: 8, display: 'flex', flexDirection: 'column', ...props.style }}>
      <header style={rowStyle}>
        <strong>{t('audio.title')}</strong>
        <span data-testid="audio-summary" style={{ opacity: 0.7, fontSize: 12 }}>{audioSummary(cfg)}</span>
        <span style={{ flex: 1 }} />
        <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input
            type="checkbox"
            data-testid="audio-on"
            checked={cfg.on}
            onChange={(e) => change((c) => ({ ...c, on: e.target.checked }))}
          />
          {t('audio.on')}
        </label>
      </header>

      <div data-testid="audio-levels" style={{ display: 'flex', gap: 10, marginBottom: 8 }}>
        {levelRows(cfg).map((l) => (
          <span key={l.id} style={{ fontSize: 11, opacity: 0.85 }}>
            {l.label} {l.gainDb} dB
          </span>
        ))}
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>{t('audio.loudnorm')}</span>
        <input
          type="checkbox"
          data-testid="audio-loudnorm-on"
          checked={cfg.loudnorm.on}
          onChange={(e) => change((c) => ({ ...c, loudnorm: { ...c.loudnorm, on: e.target.checked } }))}
        />
        <select
          data-testid="audio-loudnorm-target"
          value={cfg.loudnorm.target_lufs}
          onChange={(e) => change((c) => ({ ...c, loudnorm: { ...c.loudnorm, target_lufs: Number(e.target.value) } }))}
        >
          {LOUDNORM_TARGETS.map((v) => (
            <option key={v} value={v}>
              {v} LUFS
            </option>
          ))}
        </select>
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>{t('audio.denoise')}</span>
        <input
          type="checkbox"
          data-testid="audio-denoise-on"
          checked={cfg.denoise.on}
          onChange={(e) => change((c) => ({ ...c, denoise: { ...c.denoise, on: e.target.checked } }))}
        />
        <select
          data-testid="audio-denoise-mode"
          value={cfg.denoise.mode}
          onChange={(e) =>
            change((c) => ({ ...c, denoise: { ...c.denoise, mode: e.target.value === 'arnndn' ? 'arnndn' : 'afftdn' } }))
          }
        >
          <option value="afftdn">afftdn</option>
          <option value="arnndn">arnndn</option>
        </select>
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>{t('audio.voice')}</span>
        <select
          data-testid="audio-voice"
          value={cfg.voice.preset}
          onChange={(e) => change((c) => ({ ...c, voice: { preset: e.target.value as VoicePreset } }))}
        >
          {VOICE_PRESETS.map((p) => (
            <option key={p} value={p}>
              {t(`audio.voicePreset.${p}`)}
            </option>
          ))}
        </select>
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>{t('audio.music')}</span>
        <input
          type="text"
          data-testid="audio-music-path"
          placeholder={t('audio.musicPath')}
          value={cfg.music.path ?? ''}
          onChange={(e) => change((c) => ({ ...c, music: { ...c.music, path: e.target.value || null } }))}
          style={{ flex: 1 }}
        />
        <input
          type="number"
          data-testid="audio-music-gain"
          value={cfg.music.gain_db}
          min={-60}
          max={12}
          onChange={(e) => change((c) => ({ ...c, music: { ...c.music, gain_db: Number(e.target.value) } }))}
          style={{ width: 64 }}
        />
        <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input
            type="checkbox"
            data-testid="audio-ducking"
            checked={cfg.music.ducking.on}
            onChange={(e) => change((c) => ({ ...c, music: { ...c.music, ducking: { ...c.music.ducking, on: e.target.checked } } }))}
          />
          {t('audio.ducking')}
        </label>
      </div>

      <div style={rowStyle}>
        <span style={labelStyle}>{t('audio.sfx')}</span>
        <input
          type="text"
          data-testid="audio-sfx-dir"
          placeholder={t('audio.sfxDir')}
          value={cfg.sfx.dir ?? ''}
          onChange={(e) => change((c) => ({ ...c, sfx: { ...c.sfx, dir: e.target.value || null } }))}
          style={{ flex: 1 }}
        />
        <span data-testid="audio-sfx-count" style={{ fontSize: 12, opacity: 0.7 }}>
          {cfg.sfx.items.length}
        </span>
      </div>
    </section>
  );
}

/** The store the panel uses when it is mounted without props (kept here so tests can stay prop-driven). */
export const audioPanelStore = projectStore;
