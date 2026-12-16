import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import './i18n';
import './styles/theme.css';
import { InspectorPanel, MediaPanel, MenuBar, PreviewPanel } from './components/Panels';
import { Splitter, clamp } from './components/Splitter';
import { RecoveryPrompt } from './components/RecoveryPrompt';
import { handleMenuCommand, projectStore, selectProject, useProjectStore } from '../store';
import { PreviewPanel as LivePreviewPanel } from '../preview/PreviewPanel';
import { isLivePreviewEnabled } from '../preview/previewSupport';
import { createPlaybackClock } from '../preview/playbackClock';
import { Timeline } from '../timeline/Timeline';
import { TimelinePanelV2, timelineOf } from '../timeline/TimelinePanelV2';
import { isTimelineEnabled } from '../timeline/timelineItems';
import { CaptionsPanel, isCaptionsEnabled } from '../captions/CaptionsPanel';
import { captionsIo, loadCaptionsManifest } from '../captions/captionsIo';
import { ExportWorkflow, isExportEnabled } from '../export/ExportDialog';
import { AutoCaptionsWizard, isAutoCaptionsEnabled } from '../ai/AutoCaptionsWizard';
import { TranscriptPanel, isTranscriptEnabled } from '../transcript/TranscriptPanel';
import { AudioPanel, isAudioPanelEnabled } from '../audio/AudioPanel';
import { AiToolsPanel, isAiToolsEnabled } from '../ai/AiToolsPanel';
import { CloudSyncPanel } from '../cloud/CloudSyncPanel';
import { BrollPanel, isBrollPanelEnabled } from '../broll/BrollPanel';
import { BrandKitPanel } from '../brand/BrandKitPanel';
import { PacksPanel } from '../brand/PacksPanel';
import { SettingsPanel } from '../settings/SettingsPanel';
import type { BrandKit } from '../../shared/ipc';

const MIN_SIDE = 200;
const MIN_CENTER = 360;
const MIN_TIMELINE = 120;
const MIN_PREVIEW = 200;
const SPLIT = 6; // keep equal to --splitter-size
const MENUBAR_H = 40; // keep equal to --menubar-h

interface Sizes {
  left: number;
  right: number;
  timeline: number;
}

function useViewport() {
  const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return vp;
}

export function App() {
  const { t } = useTranslation();
  const { w, h } = useViewport();
  const [sizes, setSizes] = useState<Sizes>({ left: 260, right: 280, timeline: 200 });
  const [livePreview] = useState(isLivePreviewEnabled);
  const [captionsOn] = useState(isCaptionsEnabled);
  const [exportOn] = useState(isExportEnabled);
  const [autoCaptionsOn] = useState(isAutoCaptionsEnabled);
  const [transcriptOn] = useState(isTranscriptEnabled);
  const [audioOn] = useState(isAudioPanelEnabled);
  const [aiToolsOn] = useState(isAiToolsEnabled);
  const [brollOn] = useState(isBrollPanelEnabled);
  const [legacyTimeline] = useState(isTimelineEnabled);
  const [clock] = useState(createPlaybackClock);
  // A project with a multi-track timeline (P37+) gets the new editor; the P30 item timeline keeps projects that have none.
  const hasTimeline = useProjectStore((s) => timelineOf(selectProject(s)?.job ?? null) !== null);
  const projectFolder = useProjectStore((s) => s.folder);
  const cloudProjectId = useProjectStore((s) => (selectProject(s)?.ui?.cloudProjectId as string | undefined) ?? null);
  const editProject = useProjectStore((s) => s.edit);
  // P52: the brand kit and the packs act on the open project's job; the kit itself is remembered in project.json.
  const job = useProjectStore((s) => (selectProject(s)?.job as Record<string, unknown> | undefined) ?? null);
  const brandKit = useProjectStore((s) => (selectProject(s)?.ui?.brand as BrandKit | undefined) ?? null);

  const showLivePreview = livePreview || hasTimeline;

  // Project persistence: load the recent list and save any pending autosave when the window closes.
  useEffect(() => {
    void projectStore.getState().loadRecent();
    const onClose = () => {
      void projectStore.getState().flush();
    };
    window.addEventListener('beforeunload', onClose);
    // File menu (main process) -> project store.
    const offMenu = window.mantegleMenu?.onCommand((cmd) => {
      void handleMenuCommand(projectStore, cmd);
    });
    return () => {
      window.removeEventListener('beforeunload', onClose);
      offMenu?.();
    };
  }, []);

  // Effective sizes are re-clamped on every render so a window resize never
  // leaves the preview or timeline below a usable size.
  const left = clamp(sizes.left, MIN_SIDE, w - MIN_SIDE - 2 * SPLIT - MIN_CENTER);
  const right = clamp(sizes.right, MIN_SIDE, w - left - 2 * SPLIT - MIN_CENTER);
  const timelineMax = h - MENUBAR_H - MIN_PREVIEW - SPLIT;
  const timeline = clamp(sizes.timeline, MIN_TIMELINE, timelineMax);

  const set = (key: keyof Sizes) => (value: number) => setSizes((s) => ({ ...s, [key]: value }));

  return (
    <div className="shell" data-testid="app-shell">
      <MenuBar />
      <RecoveryPrompt />
      {exportOn && <ExportWorkflow />}
      <div className="shell__body">
        <div className="shell__top">
          <MediaPanel style={{ width: left }} />
          <Splitter
            testId="media-splitter"
            axis="col"
            value={left}
            min={MIN_SIDE}
            max={w - right - 2 * SPLIT - MIN_CENTER}
            label={t('splitter.media')}
            onChange={set('left')}
          />
          {showLivePreview ? <LivePreviewPanel clock={clock} /> : <PreviewPanel />}
          <Splitter
            testId="inspector-splitter"
            axis="col"
            invert
            value={right}
            min={MIN_SIDE}
            max={w - left - 2 * SPLIT - MIN_CENTER}
            label={t('splitter.inspector')}
            onChange={set('right')}
          />
          <InspectorPanel style={{ width: right }} />
        </div>
        <Splitter
          testId="timeline-splitter"
          axis="row"
          value={timeline}
          min={MIN_TIMELINE}
          max={timelineMax}
          label={t('splitter.timeline')}
          onChange={set('timeline')}
        />
        {!hasTimeline && legacyTimeline ? (
          <Timeline clock={clock} style={{ height: timeline }} />
        ) : (
          <TimelinePanelV2 style={{ height: timeline }} clock={showLivePreview ? clock : undefined} />
        )}
        {captionsOn && (
          <CaptionsPanel
            io={captionsIo}
            loadManifest={loadCaptionsManifest}
            style={{ height: 280 }}
          />
        )}
        {autoCaptionsOn && <AutoCaptionsWizard style={{ maxHeight: 240, overflow: 'auto' }} />}
        <CloudSyncPanel
          project={{ folder: projectFolder, projectId: cloudProjectId, version: 1 }}
          onProjectId={(id) =>
            editProject((draft) => {
              // The link is a property of the project, so it lives in project.json (ui.cloudProjectId), not in the panel.
              draft.ui.cloudProjectId = id;
            })
          }
          style={{ maxHeight: 160, overflow: 'auto' }}
        />
        <BrandKitPanel
          job={job}
          brand={brandKit}
          folder={projectFolder}
          style={{ maxHeight: 320, overflow: 'auto' }}
          onApplied={(next, kit) =>
            editProject((draft) => {
              // Both halves are the project's: the job the brand landed in, and the kit that produced it.
              draft.job = next;
              draft.ui.brand = kit;
            })
          }
        />
        <PacksPanel folder={projectFolder} style={{ maxHeight: 280, overflow: 'auto' }} />
        <SettingsPanel style={{ maxHeight: 340, overflow: 'auto' }} />
        {audioOn && <AudioPanel style={{ maxHeight: 260, overflow: 'auto' }} />}
        {aiToolsOn && <AiToolsPanel style={{ maxHeight: 240, overflow: 'auto' }} />}
        {brollOn && (
          <BrollPanel style={{ maxHeight: 300, overflow: 'auto' }} onJump={showLivePreview ? (s) => clock.seek(s) : undefined} />
        )}
        {transcriptOn && (
          <TranscriptPanel
            style={{ height: 320 }}
            onJump={showLivePreview ? (source) => clock.seek(source) : undefined}
          />
        )}
      </div>
    </div>
  );
}
