import { useTranslation } from 'react-i18next';
import { projectStore, useProjectStore } from '../../store';

/** Offered when a project opens with a crash-recovery snapshot newer than the saved file. */
export function RecoveryPrompt() {
  const { t } = useTranslation();
  const recovery = useProjectStore((s) => s.recovery);
  if (recovery === null) return null;
  return (
    <div
      className="recovery-prompt"
      role="alertdialog"
      aria-label={t('recovery.title')}
      data-testid="recovery-prompt"
    >
      <strong>{t('recovery.title')}</strong>
      <span>{t('recovery.body')}</span>
      <button
        type="button"
        data-testid="recovery-accept"
        onClick={() => void projectStore.getState().acceptRecovery()}
      >
        {t('recovery.accept')}
      </button>
      <button
        type="button"
        data-testid="recovery-discard"
        onClick={() => void projectStore.getState().discardRecovery()}
      >
        {t('recovery.discard')}
      </button>
    </div>
  );
}
