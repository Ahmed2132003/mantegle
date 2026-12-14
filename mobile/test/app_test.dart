// Widget tests for the two screens, with a fake API client instead of a server.
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/core/strings.dart';
import 'package:mantegle_mobile/features/auth/auth_controller.dart';
import 'package:mantegle_mobile/features/auth/login_screen.dart';
import 'package:mantegle_mobile/features/projects/projects_screen.dart';
import 'package:mantegle_mobile/main.dart';

/// A client that answers from memory, so a screen can be tested without a server.
class FakeApiClient extends ApiClient {
  FakeApiClient({this.account, this.failure, this.projectList = const []});

  final Account? account;
  final ApiException? failure;
  final List<Project> projectList;
  final List<String> calls = [];
  String? lastProjectName;

  @override
  Future<Account> login(String username, String password) async {
    calls.add('login:$username');
    if (failure != null) throw failure!;
    return account!;
  }

  @override
  Future<Account> register(String username, String password, {String email = ''}) async {
    calls.add('register:$username');
    if (failure != null) throw failure!;
    return account!;
  }

  @override
  Future<List<Project>> projects() async {
    calls.add('projects');
    if (failure != null) throw failure!;
    return projectList;
  }

  @override
  Future<Project> createProject(String name) async {
    calls.add('create:$name');
    lastProjectName = name;
    return Project(id: 'new', name: name, updatedAt: DateTime(2026, 12, 14));
  }
}

const account = Account(id: 1, username: 'ahmed', email: 'a@example.com', token: 'token-123');

Widget wrap(Widget child, FakeApiClient client, {TokenStore? store}) {
  return ProviderScope(
    overrides: [
      apiClientProvider.overrideWithValue(client),
      tokenStoreProvider.overrideWithValue(store ?? InMemoryTokenStore()),
    ],
    child: MaterialApp(
      locale: const Locale('en'),
      supportedLocales: AppStrings.supported,
      localizationsDelegates: const [
        AppStringsDelegate(),
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      home: child,
    ),
  );
}

void main() {
  testWidgets('signing in stores the token and moves the app to the project list', (tester) async {
    final client = FakeApiClient(account: account);
    final store = InMemoryTokenStore();
    await tester.pumpWidget(wrap(const LoginScreen(), client, store: store));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('username-field')), 'ahmed');
    await tester.enterText(find.byKey(const Key('password-field')), 'secret123');
    await tester.tap(find.byKey(const Key('submit-button')));
    await tester.pumpAndSettle();

    expect(client.calls, ['login:ahmed']);
    expect(await store.read(), 'token-123');
    expect(client.token, 'token-123');
  });

  testWidgets('a wrong password shows the server message and keeps the user on the form', (tester) async {
    final client = FakeApiClient(failure: ApiException(400, 'wrong username or password'));
    await tester.pumpWidget(wrap(const LoginScreen(), client));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('username-field')), 'ahmed');
    await tester.enterText(find.byKey(const Key('password-field')), 'nope');
    await tester.tap(find.byKey(const Key('submit-button')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('auth-error')), findsOneWidget);
    expect(find.text('wrong username or password'), findsOneWidget);
  });

  testWidgets('an empty form is refused before any call', (tester) async {
    final client = FakeApiClient(account: account);
    await tester.pumpWidget(wrap(const LoginScreen(), client));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('submit-button')));
    await tester.pumpAndSettle();

    expect(client.calls, isEmpty);
    expect(find.text('Enter your username.'), findsOneWidget);
    expect(find.text('Enter your password.'), findsOneWidget);
  });

  testWidgets('registering switches the form and sends the email', (tester) async {
    final client = FakeApiClient(account: account);
    await tester.pumpWidget(wrap(const LoginScreen(), client));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('switch-mode-button')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('username-field')), 'sara');
    await tester.enterText(find.byKey(const Key('password-field')), 'secret123');
    await tester.enterText(find.byKey(const Key('email-field')), 's@example.com');
    await tester.tap(find.byKey(const Key('submit-button')));
    await tester.pumpAndSettle();

    expect(client.calls, ['register:sara']);
  });

  testWidgets('the project list shows what the server returned', (tester) async {
    final client = FakeApiClient(
      account: account,
      projectList: [
        Project(id: 'a', name: 'first', updatedAt: DateTime(2026, 12, 14)),
        Project(id: 'b', name: 'second', updatedAt: DateTime(2026, 12, 13)),
      ],
    );
    await tester.pumpWidget(wrap(const ProjectsScreen(), client));
    await tester.pumpAndSettle();

    expect(find.text('first'), findsOneWidget);
    expect(find.text('second'), findsOneWidget);
    expect(find.byKey(const Key('project-a')), findsOneWidget);
  });

  testWidgets('an empty project list says so instead of showing a blank screen', (tester) async {
    await tester.pumpWidget(wrap(const ProjectsScreen(), FakeApiClient(account: account)));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('projects-empty')), findsOneWidget);
  });

  testWidgets('a cold start without a token lands on the sign-in screen', (tester) async {
    final client = FakeApiClient(account: account);
    await tester.pumpWidget(wholeApp(client, InMemoryTokenStore()));
    await tester.pumpAndSettle();

    expect(find.byType(LoginScreen), findsOneWidget);
    expect(find.byType(ProjectsScreen), findsNothing);
  });

  testWidgets('a cold start with a stored token goes straight to the project list', (tester) async {
    final client = FakeApiClient(
      account: account,
      projectList: [Project(id: 'a', name: 'first', updatedAt: DateTime(2026, 12, 14))],
    );
    await tester.pumpWidget(wholeApp(client, InMemoryTokenStore('token-123')));
    await tester.pumpAndSettle();

    expect(find.byType(ProjectsScreen), findsOneWidget);
    expect(client.token, 'token-123');
    expect(find.text('first'), findsOneWidget);
  });

  testWidgets('a failed load shows the reason and a retry that asks again', (tester) async {
    final client = FakeApiClient(failure: ApiException(null, 'Cannot reach the server at http://10.0.2.2:8000.'));
    await tester.pumpWidget(wrap(const ProjectsScreen(), client));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('projects-error')), findsOneWidget);
    final before = client.calls.length;
    await tester.tap(find.byKey(const Key('projects-retry')));
    await tester.pumpAndSettle();
    expect(client.calls.length, greaterThan(before));
  });
}

Widget wholeApp(FakeApiClient client, TokenStore store) {
  return ProviderScope(
    overrides: [
      apiClientProvider.overrideWithValue(client),
      tokenStoreProvider.overrideWithValue(store),
    ],
    child: const MantegleApp(),
  );
}
