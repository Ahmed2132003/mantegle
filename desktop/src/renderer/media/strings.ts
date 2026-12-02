// Media Bin texts. Kept next to the component so the shared i18n resources stay untouched; follows the app language.
import { useTranslation } from 'react-i18next';

const EN = {
  import: 'Import',
  grid: 'Grid',
  list: 'List',
  copy: 'Copy into project',
  link: 'Link to original',
  importMode: 'Import mode',
  noProject: 'Open or create a project to import media.',
  empty: 'No media yet. Import files or drop them here.',
  dropHere: 'Drop files to import',
  pending: 'Pending',
  ready: 'Ready',
  error: 'Error',
  processing: 'Processing',
  retry: 'Retry',
  relink: 'Relink',
  rename: 'Rename',
  remove: 'Remove',
  thumbnails: 'Thumbnails',
  waveform: 'Waveform',
  proxy: 'Proxy',
  duplicate: 'Already in the project',
  skipped: 'Skipped',
  audioOnly: 'Audio',
} as const;

const AR: Record<keyof typeof EN, string> = {
  import: 'استيراد',
  grid: 'شبكة',
  list: 'قائمة',
  copy: 'نسخ إلى المشروع',
  link: 'ربط بالأصل',
  importMode: 'وضع الاستيراد',
  noProject: 'افتح مشروعًا أو أنشئ واحدًا لاستيراد الوسائط.',
  empty: 'لا توجد وسائط بعد. استورد ملفات أو أسقطها هنا.',
  dropHere: 'أسقط الملفات للاستيراد',
  pending: 'قيد الانتظار',
  ready: 'جاهز',
  error: 'خطأ',
  processing: 'قيد المعالجة',
  retry: 'إعادة المحاولة',
  relink: 'إعادة الربط',
  rename: 'إعادة تسمية',
  remove: 'إزالة',
  thumbnails: 'الصور المصغرة',
  waveform: 'الموجة الصوتية',
  proxy: 'نسخة وكيلة',
  duplicate: 'موجود بالفعل في المشروع',
  skipped: 'تم التخطي',
  audioOnly: 'صوت',
};

export type MediaTextKey = keyof typeof EN;

export function useMediaText(): (key: MediaTextKey) => string {
  const { i18n } = useTranslation();
  const table: Record<MediaTextKey, string> = i18n.language === 'ar' ? AR : EN;
  return (key) => table[key];
}
