// Arabic and English strings, with the locale the app follows.
//
// A map and a delegate instead of generated ARB files: two languages, a handful of screens, and nothing to regenerate when a
// string changes. If the app grows past a few dozen strings, gen_l10n is the next step, not a rewrite.
import 'package:flutter/material.dart';

class AppStrings {
  const AppStrings(this.locale);

  final Locale locale;

  static const List<Locale> supported = [Locale('ar'), Locale('en')];
  static const Locale fallback = Locale('en');

  static const Map<String, Map<String, String>> _values = {
    'en': {
      'appTitle': 'Mantegle',
      'login': 'Log in',
      'register': 'Create an account',
      'username': 'Username',
      'password': 'Password',
      'email': 'Email (optional)',
      'signIn': 'Sign in',
      'signUp': 'Sign up',
      'signOut': 'Sign out',
      'projects': 'Projects',
      'noProjects': 'No projects yet.',
      'newProject': 'New project',
      'projectName': 'Project name',
      'create': 'Create',
      'cancel': 'Cancel',
      'retry': 'Try again',
      'loading': 'Loading...',
      'usernameRequired': 'Enter your username.',
      'passwordRequired': 'Enter your password.',
      'switchToRegister': 'No account yet? Create one',
      'switchToLogin': 'Already have an account? Log in',
      'server': 'Server',
    },
    'ar': {
      'appTitle': 'منتجلي',
      'login': 'تسجيل الدخول',
      'register': 'حساب جديد',
      'username': 'اسم المستخدم',
      'password': 'كلمة السر',
      'email': 'الإيميل (اختياري)',
      'signIn': 'دخول',
      'signUp': 'إنشاء الحساب',
      'signOut': 'خروج',
      'projects': 'المشاريع',
      'noProjects': 'مفيش مشاريع لسه.',
      'newProject': 'مشروع جديد',
      'projectName': 'اسم المشروع',
      'create': 'إنشاء',
      'cancel': 'إلغاء',
      'retry': 'حاول تاني',
      'loading': 'جاري التحميل...',
      'usernameRequired': 'اكتب اسم المستخدم.',
      'passwordRequired': 'اكتب كلمة السر.',
      'switchToRegister': 'معندكش حساب؟ اعمل واحد',
      'switchToLogin': 'عندك حساب؟ ادخل',
      'server': 'السيرفر',
    },
  };

  String get code => _values.containsKey(locale.languageCode) ? locale.languageCode : fallback.languageCode;

  String call(String key) => _values[code]?[key] ?? _values[fallback.languageCode]![key] ?? key;

  static AppStrings of(BuildContext context) =>
      Localizations.of<AppStrings>(context, AppStrings) ?? const AppStrings(fallback);
}

class AppStringsDelegate extends LocalizationsDelegate<AppStrings> {
  const AppStringsDelegate();

  @override
  bool isSupported(Locale locale) => AppStrings.supported.any((l) => l.languageCode == locale.languageCode);

  @override
  Future<AppStrings> load(Locale locale) async => AppStrings(locale);

  @override
  bool shouldReload(covariant LocalizationsDelegate<AppStrings> old) => false;
}

extension AppStringsX on BuildContext {
  AppStrings get strings => AppStrings.of(this);
}
