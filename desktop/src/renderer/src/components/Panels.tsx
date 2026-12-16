import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { MENU_MENUS } from '../../../shared/ipc';
import type { MenuMenuName, SidecarLogEntry } from '../../../shared/ipc';
import { useTranslation } from 'react-i18next';
import { setLanguage } from '../i18n';
import type { AppLanguage } from '../i18n';
import { MediaBin } from '../../media/MediaBin';
import { TemplateGallery } from '../../templates/TemplateGallery';
import { FormRenderer } from '../../forms/FormRenderer';
import { createFormStore } from '../../forms/formStore';
import { projectStore } from '../../store';
import { InspectorConnected } from '../../inspector/Inspector';

/** App-wide template/form state; it edits the open project's job through the P14 command stack. */
const formStore = createFormStore({ project: projectStore, rpc: () => window.mantegle?.rpc });

interface PanelProps {
  testId: string;
  title: string;
  hint: string;
  className: string;
  style?: CSSProperties;
  children?: ReactNode;
}

function Panel({ testId, title, hint, className, style, children }: PanelProps) {
  return (
    <section className={`panel ${className}`} data-testid={testId} aria-label={title} style={style}>
      <div className="panel__title">{title}</div>
      <div className="panel__body">{hint}</div>
      {children ? <div className="panel__content">{children}</div> : null}
    </section>
  );
}

const MAX_LOG_ROWS = 200;

/** Live sidecar log view. window.mantegle is absent outside Electron (tests, plain browser). */
export function LogsPanel() {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<SidecarLogEntry[]>([]);
  useEffect(() => {
    const api = window.mantegle;
    if (!api) return undefined;
    let live = true;
    const off = api.onLog((e) => setEntries((cur) => [...cur, e].slice(-MAX_LOG_ROWS)));
    void api.getLogs().then((initial) => {
      if (!live) return;
      setEntries((cur) => {
        const seen = new Set(cur.map((e) => e.seq));
        return [...initial.filter((e) => !seen.has(e.seq)), ...cur].slice(-MAX_LOG_ROWS);
      });
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return (
    <div data-testid="logs-panel" aria-label={t('panel.logs')} style={{ padding: '4px 8px' }}>
      <div style={{ fontWeight: 600 }}>{t('panel.logs')}</div>
      {entries.length === 0 ? (
        <div>{t('panel.logsEmpty')}</div>
      ) : (
        <ul
          data-testid="logs-list"
          style={{
            margin: 0,
            padding: 0,
            listStyle: 'none',
            maxHeight: 160,
            overflow: 'auto',
            fontFamily: 'monospace',
            fontSize: 11,
          }}
        >
          {entries.map((e) => (
            <li key={e.seq} data-level={e.level} dir="auto">
              [{e.source}] {e.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function MenuBar() {
  const { t, i18n } = useTranslation();
  const next: AppLanguage = i18n.language === 'ar' ? 'en' : 'ar';
  // The window hides the native menu bar, so these open the same File/Edit/View/Help menus the accelerators use.
  const openMenu = (menu: MenuMenuName, el: HTMLElement): void => {
    const api = window.mantegleMenu;
    if (!api?.popup) return;
    const rect = el.getBoundingClientRect();
    void api.popup({ menu, x: Math.round(rect.left), y: Math.round(rect.bottom) });
  };
  return (
    <header className="menubar" data-testid="menu-bar">
      <h1 className="menubar__brand">Mantegle</h1>
      {MENU_MENUS.map((key) => (
        <button
          key={key}
          type="button"
          className="menubar__item"
          data-testid={`menu-${key}`}
          aria-haspopup="menu"
          onClick={(e) => openMenu(key, e.currentTarget)}
        >
          {t(`menu.${key}`)}
        </button>
      ))}
      <span className="menubar__spacer" />
      <button
        type="button"
        className="menubar__lang"
        data-testid="language-toggle"
        title={t('language.switchTo')}
        lang={next}
        onClick={() => {
          void setLanguage(next);
        }}
      >
        {t('language.other')}
      </button>
    </header>
  );
}

export function MediaPanel({ style }: { style?: CSSProperties }) {
  const { t } = useTranslation();
  return (
    <Panel
      testId="media-panel"
      title={t('panel.media')}
      hint={t('panel.mediaHint')}
      className="panel--side"
      style={style}
    >
      <MediaBin />
      <TemplateGallery store={formStore} />
    </Panel>
  );
}

export function PreviewPanel() {
  const { t } = useTranslation();
  return (
    <Panel
      testId="preview-panel"
      title={t('panel.preview')}
      hint={t('panel.previewHint')}
      className="panel--center"
    />
  );
}

export function InspectorPanel({ style }: { style?: CSSProperties }) {
  const { t } = useTranslation();
  return (
    <Panel
      testId="inspector-panel"
      title={t('panel.inspector')}
      hint={t('panel.inspectorHint')}
      className="panel--side"
      style={style}
    >
      <InspectorConnected />
      <FormRenderer store={formStore} />
      <LogsPanel />
    </Panel>
  );
}

export function TimelinePanel({ style }: { style?: CSSProperties }) {
  const { t } = useTranslation();
  return (
    <Panel
      testId="timeline-panel"
      title={t('panel.timeline')}
      hint={t('panel.timelineHint')}
      className="panel--timeline"
      style={style}
    />
  );
}
