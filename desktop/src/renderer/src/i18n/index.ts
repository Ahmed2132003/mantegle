import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

export type AppLanguage = 'en' | 'ar';
export const LANGUAGE_STORAGE_KEY = 'mantegle.language';

const en = {
  menu: { file: 'File', edit: 'Edit', view: 'View', help: 'Help' },
  panel: {
    media: 'Media & Templates',
    mediaHint: 'Media and templates will appear here',
    preview: 'Preview',
    previewHint: 'Preview area',
    inspector: 'Inspector',
    inspectorHint: 'Select an item to see its properties',
    timeline: 'Timeline',
    timelineHint: 'Timeline placeholder',
    logs: 'Sidecar logs',
    logsEmpty: 'No log entries yet',
  },
  splitter: {
    media: 'Resize media panel',
    inspector: 'Resize inspector panel',
    timeline: 'Resize timeline',
  },
  media: {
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
  },
  language: { other: 'العربية', switchTo: 'Switch language' },
  form: {
    noProject: 'Open a project to edit its settings',
    noTemplate: 'Choose a template to edit its settings',
    unsupported: 'This template has no form yet',
    validating: 'Validating…',
    invalidJson: 'Invalid JSON',
    otherIssues: 'Other validation issues',
    mediaNone: 'None',
    mediaPending: 'processing',
    mediaMissing: 'unavailable',
    mediaPath: 'or type a file path',
    fontDefault: 'Default font',
    fontPath: 'or type a font name / path',
  },
  gallery: {
    title: 'Templates',
    refresh: 'Refresh',
    loading: 'Loading…',
    empty: 'No templates available',
    failed: 'Could not load templates',
    saved: 'Saved style',
    soon: 'Coming soon',
    warning: 'Has warnings',
    invalid: 'Invalid',
    saveStyle: 'Save as style',
    styleName: 'Style name',
    styleExists: 'A style with this name already exists. Overwrite it?',
    overwrite: 'Overwrite',
    cancel: 'Cancel',
    styleFailed: 'Could not save the style',
  },
  recovery: {
    title: 'Recover unsaved changes?',
    body: 'The app closed before your last edits were saved. Restore them or keep the saved project.',
    accept: 'Restore',
    discard: 'Discard',
  },
  captions: {
    title: 'Captions',
    import: 'Import SRT',
    export: 'Export SRT',
    apply: 'Apply',
    add: 'Add cue',
    delete: 'Delete',
    split: 'Split',
    merge: 'Merge selected',
    select: 'Select',
    start: 'Start',
    end: 'End',
    text: 'Text',
    stream: 'Caption track',
    highlight: 'Highlight words',
    noProject: 'Open a project to apply captions',
    noStream: 'No caption track in this project yet',
    blocked: 'Fix the validation errors before applying',
    applied: 'Captions applied',
    noWriter: 'Saving caption files is not available',
    legacy: 'This project uses an older captions format that the editor cannot change',
    confirmImport: 'Replace the unsaved caption edits?',
    confirmSwitch: 'Discard the unsaved caption edits?',
    err: {
      splitBounds: 'The split point is outside the cue',
      splitText: 'Not enough words to split',
      mergeSelect: 'Select two different cues to merge',
      notFound: 'Cue not found',
    },
    issue: {
      overlap: 'Overlap',
      invalidDuration: 'Invalid duration',
      emptyText: 'Empty text',
      malformedTimestamp: 'Malformed timestamp',
      orphanText: 'Ignored text',
      noCues: 'No cues',
      invalidTime: 'Invalid time',
      negativeTime: 'Negative time',
    },
  },
  autoCaptions: {
    title: 'Auto captions',
    language: 'Language',
    languages: { auto: 'Auto-detect', ar: 'Arabic', en: 'English' },
    model: 'Model',
    style: 'Caption style',
    styles: { srt: 'Subtitles (SRT)', words: 'Words (karaoke)' },
    start: 'Generate captions',
    cancel: 'Cancel',
    apply: 'Apply to project',
    retry: 'Back to options',
    step: {
      options: 'Choose options',
      checking: 'Checking the model…',
      download: 'Downloading the model…',
      transcribing: 'Transcribing…',
      review: 'Review',
      done: 'Done',
      error: 'Something went wrong',
      cancelled: 'Cancelled',
    },
    result: '{{n}} words, language: {{language}}',
    reviewHint: 'Apply the transcript, then edit it in the Captions panel.',
    done: 'Captions applied. Edit them in the Captions panel.',
    cancelled: 'Captions generation was cancelled',
    noProject: 'Open a project first',
    noVideo: 'Import a video first',
    noRpc: 'The engine is not available',
    legacy: 'This project uses an older captions format that cannot be changed',
    guidance:
      'The speech engine is not installed. Install it with: pip install faster-whisper, then restart the app.',
    modelMissing: 'The model is not installed. Go back and choose it again to download it.',
  },
};

const ar = {
  menu: { file: 'ملف', edit: 'تحرير', view: 'عرض', help: 'مساعدة' },
  panel: {
    media: 'الوسائط والقوالب',
    mediaHint: 'ستظهر الوسائط والقوالب هنا',
    preview: 'المعاينة',
    previewHint: 'منطقة المعاينة',
    inspector: 'الخصائص',
    inspectorHint: 'اختر عنصرًا لعرض خصائصه',
    timeline: 'الخط الزمني',
    timelineHint: 'مكان الخط الزمني',
    logs: 'سجل المحرك',
    logsEmpty: 'لا توجد سجلات بعد',
  },
  splitter: {
    media: 'تغيير حجم لوحة الوسائط',
    inspector: 'تغيير حجم لوحة الخصائص',
    timeline: 'تغيير حجم الخط الزمني',
  },
  media: {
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
  },
  language: { other: 'English', switchTo: 'تبديل اللغة' },
  form: {
    noProject: 'افتح مشروعًا لتعديل إعداداته',
    noTemplate: 'اختر قالبًا لتعديل إعداداته',
    unsupported: 'لا يوجد نموذج إعدادات لهذا القالب بعد',
    validating: 'جارٍ التحقق…',
    invalidJson: 'JSON غير صالح',
    otherIssues: 'ملاحظات تحقق أخرى',
    mediaNone: 'بدون',
    mediaPending: 'قيد المعالجة',
    mediaMissing: 'غير متاح',
    mediaPath: 'أو اكتب مسار الملف',
    fontDefault: 'الخط الافتراضي',
    fontPath: 'أو اكتب اسم الخط / مساره',
  },
  gallery: {
    title: 'القوالب',
    refresh: 'تحديث',
    loading: 'جارٍ التحميل…',
    empty: 'لا توجد قوالب متاحة',
    failed: 'تعذّر تحميل القوالب',
    saved: 'نمط محفوظ',
    soon: 'قريبًا',
    warning: 'يحتوي تحذيرات',
    invalid: 'غير صالح',
    saveStyle: 'حفظ كنمط',
    styleName: 'اسم النمط',
    styleExists: 'يوجد نمط بهذا الاسم بالفعل. هل تريد استبداله؟',
    overwrite: 'استبدال',
    cancel: 'إلغاء',
    styleFailed: 'تعذّر حفظ النمط',
  },
  recovery: {
    title: 'استرجاع التغييرات غير المحفوظة؟',
    body: 'أُغلق التطبيق قبل حفظ آخر تعديلاتك. استرجعها أو أبقِ المشروع المحفوظ.',
    accept: 'استرجاع',
    discard: 'تجاهل',
  },
  captions: {
    title: 'الترجمة',
    import: 'استيراد SRT',
    export: 'تصدير SRT',
    apply: 'تطبيق',
    add: 'إضافة مقطع',
    delete: 'حذف',
    split: 'تقسيم',
    merge: 'دمج المحدد',
    select: 'تحديد',
    start: 'البداية',
    end: 'النهاية',
    text: 'النص',
    stream: 'مسار الترجمة',
    highlight: 'تمييز الكلمات',
    noProject: 'افتح مشروعًا لتطبيق الترجمة',
    noStream: 'لا يوجد مسار ترجمة في المشروع بعد',
    blocked: 'أصلح أخطاء التحقق قبل التطبيق',
    applied: 'تم تطبيق الترجمة',
    noWriter: 'حفظ ملفات الترجمة غير متاح',
    legacy: 'يستخدم المشروع صيغة ترجمة قديمة لا يستطيع المحرر تعديلها',
    confirmImport: 'استبدال تعديلات الترجمة غير المطبقة؟',
    confirmSwitch: 'تجاهل تعديلات الترجمة غير المطبقة؟',
    err: {
      splitBounds: 'نقطة التقسيم خارج المقطع',
      splitText: 'لا توجد كلمات كافية للتقسيم',
      mergeSelect: 'حدّد مقطعين مختلفين لدمجهما',
      notFound: 'المقطع غير موجود',
    },
    issue: {
      overlap: 'تداخل',
      invalidDuration: 'مدة غير صالحة',
      emptyText: 'نص فارغ',
      malformedTimestamp: 'توقيت غير صالح',
      orphanText: 'نص مُتجاهَل',
      noCues: 'لا توجد مقاطع',
      invalidTime: 'وقت غير صالح',
      negativeTime: 'وقت سالب',
    },
  },
  autoCaptions: {
    title: 'الترجمة التلقائية',
    language: 'اللغة',
    languages: { auto: 'تحديد تلقائي', ar: 'العربية', en: 'الإنجليزية' },
    model: 'النموذج',
    style: 'نمط الترجمة',
    styles: { srt: 'ترجمة (SRT)', words: 'كلمات (كاريوكي)' },
    start: 'إنشاء الترجمة',
    cancel: 'إلغاء',
    apply: 'تطبيق على المشروع',
    retry: 'العودة إلى الخيارات',
    step: {
      options: 'اختر الإعدادات',
      checking: 'جارٍ فحص النموذج…',
      download: 'جارٍ تنزيل النموذج…',
      transcribing: 'جارٍ التفريغ النصي…',
      review: 'مراجعة',
      done: 'تم',
      error: 'حدث خطأ',
      cancelled: 'تم الإلغاء',
    },
    result: '{{n}} كلمة، اللغة: {{language}}',
    reviewHint: 'طبّق النص ثم عدّله في لوحة الترجمة.',
    done: 'تم تطبيق الترجمة. عدّلها في لوحة الترجمة.',
    cancelled: 'تم إلغاء إنشاء الترجمة',
    noProject: 'افتح مشروعًا أولًا',
    noVideo: 'استورد فيديو أولًا',
    noRpc: 'المحرك غير متاح',
    legacy: 'يستخدم المشروع صيغة ترجمة قديمة لا يمكن تعديلها',
    guidance:
      'محرك التعرف على الكلام غير مثبّت. ثبّته بالأمر: pip install faster-whisper ثم أعد تشغيل التطبيق.',
    modelMissing: 'النموذج غير مثبّت. ارجع واختره مرة أخرى لتنزيله.',
  },
};

function isLanguage(value: unknown): value is AppLanguage {
  return value === 'en' || value === 'ar';
}

export function readStoredLanguage(): AppLanguage {
  try {
    const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (isLanguage(stored)) return stored;
  } catch {
    // storage unavailable: fall back to English
  }
  return 'en';
}

export function applyDocumentLanguage(lng: AppLanguage): void {
  const root = document.documentElement;
  root.lang = lng;
  root.dir = lng === 'ar' ? 'rtl' : 'ltr';
}

const initial = readStoredLanguage();

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ar: { translation: ar } },
  lng: initial,
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  initImmediate: false,
  react: { useSuspense: false },
});

applyDocumentLanguage(initial);
i18n.on('languageChanged', (lng: string) => {
  if (isLanguage(lng)) applyDocumentLanguage(lng);
});

export async function setLanguage(lng: AppLanguage): Promise<void> {
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lng);
  } catch {
    // storage unavailable: the language still switches for this session
  }
  applyDocumentLanguage(lng);
  await i18n.changeLanguage(lng);
}

/** Translation helper; a missing key renders as the key itself (never throws). */
export const t = i18n.t.bind(i18n);

export default i18n;
