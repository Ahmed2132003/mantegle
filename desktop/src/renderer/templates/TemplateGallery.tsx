import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';
import { useTranslation } from 'react-i18next';
import { entryKey } from '../forms/formStore';
import type { FormState } from '../forms/formStore';

/** Built-in templates and saved styles, exactly as list_templates reports them. */
export function TemplateGallery({ store }: { store: StoreApi<FormState> }) {
  const { t } = useTranslation();
  const templates = useStore(store, (s) => s.templates);
  const loading = useStore(store, (s) => s.loading);
  const error = useStore(store, (s) => s.templatesError);
  const selected = useStore(store, (s) => s.selected);
  const saving = useStore(store, (s) => s.savingStyle);
  const styleError = useStore(store, (s) => s.styleError);
  const [styleName, setStyleName] = useState('');
  const saveStyle = (overwrite: boolean): void => {
    void store
      .getState()
      .saveCurrentAsStyle(styleName, overwrite)
      .then((r) => {
        if (r.ok) setStyleName('');
      });
  };

  useEffect(() => {
    void store.getState().loadTemplates();
  }, [store]);

  const selKey = selected ? entryKey(selected) : null;
  // No sidecar API (tests, plain browser) is not an error worth showing.
  const shownError = error !== null && error.code !== 'NO_API' ? error : null;

  return (
    <div data-testid="template-gallery" style={{ padding: '4px 8px' }}>
      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        <strong>{t('gallery.title')}</strong>
        <button
          type="button"
          data-testid="gallery-refresh"
          disabled={loading}
          onClick={() => void store.getState().loadTemplates()}
        >
          {t('gallery.refresh')}
        </button>
        {loading && <span data-testid="gallery-loading">{t('gallery.loading')}</span>}
      </div>
      <div data-testid="gallery-save-style" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
        <input
          type="text"
          dir="auto"
          data-testid="gallery-style-name"
          aria-label={t('gallery.styleName')}
          placeholder={t('gallery.styleName')}
          value={styleName}
          onChange={(e) => {
            setStyleName(e.target.value);
            if (styleError !== null) store.setState({ styleError: null });
          }}
        />
        <button
          type="button"
          data-testid="gallery-style-save"
          disabled={saving || styleName.trim() === ''}
          onClick={() => saveStyle(false)}
        >
          {t('gallery.saveStyle')}
        </button>
      </div>
      {styleError?.code === 'TEMPLATE_EXISTS' && (
        <div data-testid="gallery-style-confirm" role="alertdialog" dir="auto">
          {t('gallery.styleExists')}{' '}
          <button type="button" data-testid="gallery-style-overwrite" disabled={saving} onClick={() => saveStyle(true)}>
            {t('gallery.overwrite')}
          </button>{' '}
          <button
            type="button"
            data-testid="gallery-style-cancel"
            onClick={() => store.setState({ styleError: null })}
          >
            {t('gallery.cancel')}
          </button>
        </div>
      )}
      {styleError !== null && styleError.code !== 'TEMPLATE_EXISTS' && (
        <div data-testid="gallery-style-error" role="alert" dir="auto">
          {t('gallery.styleFailed')}: {styleError.message}
        </div>
      )}
      {shownError && (
        <div data-testid="gallery-error" role="alert" dir="auto">
          {t('gallery.failed')}: {shownError.message}
        </div>
      )}
      {templates.length === 0 && !loading && !shownError ? (
        <div data-testid="gallery-empty">{t('gallery.empty')}</div>
      ) : (
        <ul data-testid="gallery-list" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {templates.map((e) => {
            const key = entryKey(e);
            return (
              <li key={key}>
                <button
                  type="button"
                  data-testid={`gallery-item-${key}`}
                  data-saved={e.saved}
                  aria-pressed={selKey === key}
                  disabled={e.comingSoon}
                  onClick={() => void store.getState().selectTemplate(e)}
                  style={{ display: 'block', width: '100%', textAlign: 'start' }}
                >
                  <span data-testid={`gallery-name-${key}`} dir="auto">
                    {e.name}
                  </span>
                  {e.desc !== '' && (
                    <span
                      data-testid={`gallery-desc-${key}`}
                      dir="auto"
                      style={{ display: 'block', fontSize: 11 }}
                    >
                      {e.desc}
                    </span>
                  )}
                  {e.saved && <span data-testid={`gallery-saved-${key}`}> [{t('gallery.saved')}]</span>}
                  {e.comingSoon && <span> [{t('gallery.soon')}]</span>}
                  {e.saved && e.status === 'warning' && <span> [{t('gallery.warning')}]</span>}
                  {e.saved && e.status === 'invalid' && <span> [{t('gallery.invalid')}]</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
