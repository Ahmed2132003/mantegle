// Opening a desktop project on the phone: what it refuses to edit, and what it says after a push.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/features/projects/desktop_project_screen.dart';
import 'package:mantegle_mobile/features/projects/sync_service.dart';

class FakeSyncApi implements ProjectSyncApi {
  FakeSyncApi({this.outcome = const SyncOutcome(kind: SyncKind.pushed, projectId: 'p1', version: 3)});

  final SyncOutcome outcome;
  final List<int> pushedVersions = [];
  final List<int> packages = [];

  @override
  Future<SyncOutcome> push(String projectId, int baseVersion, List<int> packageBytes) async {
    pushedVersions.add(baseVersion);
    packages.add(packageBytes.length);
    return outcome;
  }

  @override
  Future<List<int>> pull(String projectId) async => const [1, 2, 3];

  @override
  Future<SyncOutcome> importPackage(List<int> packageBytes) async =>
      const SyncOutcome(kind: SyncKind.imported, projectId: 'p9');
}

Future<void> pump(WidgetTester tester, ProjectSyncApi api) async {
  await tester.pumpWidget(MaterialApp(
    home: DesktopProjectScreen(
      api: api,
      projectId: 'p1',
      name: 'Desktop project',
      version: 2,
      job: const {
        'template': 3,
        't3': {'frame_style': 'skewed'},
        'elements': <Object>[],
        'texts': <Object>[],
      },
      editable: const {'t3'},
      packageBytes: const [1, 2, 3, 4],
    ),
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the parts the phone does not edit are listed as read-only', (tester) async {
    await pump(tester, FakeSyncApi());
    expect(find.byKey(const ValueKey('readonly-elements')), findsOneWidget);
    expect(find.byKey(const ValueKey('readonly-texts')), findsOneWidget);
    expect(find.byKey(const ValueKey('readonly-t3')), findsNothing, reason: 't3 is what the phone edits');
    expect(find.text('read-only'), findsNWidgets(2));
  });

  testWidgets('pushing sends the version it opened at, and shows the new one', (tester) async {
    final api = FakeSyncApi();
    await pump(tester, api);
    await tester.tap(find.byKey(const ValueKey('desktop-push')));
    await tester.pumpAndSettle();
    expect(api.pushedVersions, [2]);
    expect(api.packages, [4]);
    expect(find.textContaining('Pushed as version 3'), findsOneWidget);
    expect(find.textContaining('Version 3'), findsOneWidget);
  });

  testWidgets('a conflict says both copies were kept, in the server words', (tester) async {
    final api = FakeSyncApi(
      outcome: const SyncOutcome(
        kind: SyncKind.conflict,
        version: 5,
        copyId: 'copy-1',
        detail: 'this device started from version 2 and the project is at version 5; both copies were kept',
      ),
    );
    await pump(tester, api);
    await tester.tap(find.byKey(const ValueKey('desktop-push')));
    await tester.pumpAndSettle();
    expect(find.textContaining('both copies were kept'), findsOneWidget);
    expect(find.textContaining('Kept both copies'), findsOneWidget);
  });
}
