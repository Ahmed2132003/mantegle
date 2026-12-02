import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { setLanguage } from '../i18n';
import type { AppLanguage } from '../i18n';

interface PanelProps {
  testId: string;
  title: string;
  hint: string;
  className: string;
  style?: CSSProperties;
}

function Panel({ testId, title, hint, className, style }: PanelProps) {
  return (
    <section className={`panel ${className}`} data-testid={testId} aria-label={title} style={style}>
      <div className="panel__title">{title}</div>
      <div className="panel__body">{hint}</div>
    </section>
  );
}

export function MenuBar() {
  const { t, i18n } = useTranslation();
  const next: AppLanguage = i18n.language === 'ar' ? 'en' : 'ar';
  return (
    <header className="menubar" data-testid="menu-bar">
      <h1 className="menubar__brand">Mantegle</h1>
      {(['file', 'edit', 'view', 'help'] as const).map((key) => (
        <span key={key} className="menubar__item">
          {t(`menu.${key}`)}
        </span>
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
    />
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
    />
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
