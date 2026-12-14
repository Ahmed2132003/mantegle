// Entry point, the router, and the app widget.
//
// Two routes only: sign in, and the project list. The router decides between them from the auth state, so a signed-out cold
// start lands on sign in and a signed-in one goes straight to the projects.
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'core/strings.dart';
import 'core/theme.dart';
import 'features/auth/auth_controller.dart';
import 'features/auth/login_screen.dart';
import 'features/projects/projects_screen.dart';

final routerProvider = Provider<GoRouter>((ref) {
  return GoRouter(
    initialLocation: '/projects',
    // Listen to the auth state so a sign-out or an expired token moves the user without any screen pushing a route.
    refreshListenable: _AuthRefresh(ref),
    redirect: (context, state) {
      final signedIn = ref.read(authControllerProvider).signedIn;
      final atLogin = state.matchedLocation == '/login';
      if (!signedIn) return atLogin ? null : '/login';
      return atLogin ? '/projects' : null;
    },
    routes: [
      GoRoute(path: '/login', builder: (context, state) => const LoginScreen()),
      GoRoute(path: '/projects', builder: (context, state) => const ProjectsScreen()),
    ],
  );
});

/// Bridges a Riverpod provider to the Listenable go_router wants.
class _AuthRefresh extends ChangeNotifier {
  _AuthRefresh(Ref ref) {
    ref.listen<AuthState>(authControllerProvider, (previous, next) {
      if (previous?.signedIn != next.signedIn) notifyListeners();
    });
  }
}

class MantegleApp extends ConsumerWidget {
  const MantegleApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final router = ref.watch(routerProvider);
    return MaterialApp.router(
      title: 'Mantegle',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.dark(),
      darkTheme: AppTheme.dark(),
      themeMode: ThemeMode.dark,
      routerConfig: router,
      // Arabic first: the app is built for an Arabic-speaking user, and Arabic is the direction it is designed in.
      locale: const Locale('ar'),
      supportedLocales: AppStrings.supported,
      localizationsDelegates: const [
        AppStringsDelegate(),
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
    );
  }
}

void main() {
  runApp(const ProviderScope(child: MantegleApp()));
}
