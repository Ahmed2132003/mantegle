// Widget tests for the manifest-driven form: gates, visibleIf, the field types, and the values it hands back.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/features/templates/manifest_form.dart';
import 'package:mantegle_mobile/features/templates/template_picker.dart';
import 'package:mantegle_mobile/features/templates/templates_service.dart';

import 'templates_test.dart' show manifestJson;

Future<void> pumpForm(
  WidgetTester tester,
  TemplateManifest manifest, {
  GlobalKey<ManifestFormState>? key,
  Map<String, String> serverErrors = const {},
  Map<String, Object?>? initialValues,
  bool arabic = false,
}) async {
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(
      body: SingleChildScrollView(
        child: ManifestForm(
          key: key,
          manifest: manifest,
          arabic: arabic,
          initialValues: initialValues,
          serverErrors: serverErrors,
        ),
      ),
    ),
  ));
  await tester.pumpAndSettle();
}

void main() {
  final manifest = TemplateManifest.fromJson(manifestJson());

  testWidgets('the form starts from the manifest defaults', (tester) async {
    final key = GlobalKey<ManifestFormState>();
    await pumpForm(tester, manifest, key: key);
    expect(key.currentState!.values['frame.style'], 'skewed');
    expect(key.currentState!.values['frame.skew'], 1.0);
    expect(find.text('Frame on'), findsOneWidget);
    expect(find.text('Skew'), findsOneWidget);
  });

  testWidgets('a closed gate hides the rest of its group', (tester) async {
    final key = GlobalKey<ManifestFormState>();
    await pumpForm(tester, manifest, key: key);
    expect(find.text('Style'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('field-frame.on')));
    await tester.pumpAndSettle();
    expect(key.currentState!.values['frame.on'], isFalse);
    expect(find.text('Style'), findsNothing);
    expect(find.text('Frame on'), findsOneWidget);
  });

  testWidgets('visibleIf hides a field until its condition holds', (tester) async {
    await pumpForm(tester, manifest);
    expect(find.text('Skew'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('field-frame.style')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('straight').last);
    await tester.pumpAndSettle();
    expect(find.text('Skew'), findsNothing);
    expect(find.text('Style'), findsOneWidget);
  });

  testWidgets('an enum shows exactly the manifest options', (tester) async {
    await pumpForm(tester, manifest);
    await tester.tap(find.byKey(const ValueKey('field-frame.style')));
    await tester.pumpAndSettle();
    expect(find.text('skewed'), findsWidgets);
    expect(find.text('straight'), findsWidgets);
    expect(find.text('diagonal'), findsNothing);
  });

  testWidgets('a number outside its range is refused before the server sees it', (tester) async {
    final key = GlobalKey<ManifestFormState>();
    await pumpForm(tester, manifest, key: key);
    await tester.enterText(find.byKey(const ValueKey('field-frame.skew')), '9');
    await tester.pumpAndSettle();
    expect(key.currentState!.values['frame.skew'], 9.0);
    final errors = key.currentState!.validate();
    expect(errors['frame.skew'], contains('at most'));
    await tester.pumpAndSettle();
    expect(find.textContaining('at most'), findsOneWidget);
  });

  testWidgets('a list keeps its items and respects the maximum', (tester) async {
    final key = GlobalKey<ManifestFormState>();
    await pumpForm(tester, manifest, key: key);
    await tester.enterText(find.byKey(const ValueKey('field-roles')), 'one, two, three, four');
    await tester.pumpAndSettle();
    expect(key.currentState!.values['roles'], ['one', 'two', 'three', 'four']);
    expect(key.currentState!.validate()['roles'], contains('at most 3'));
  });

  testWidgets('a bad colour and a bad time are caught, a good time is not', (tester) async {
    final key = GlobalKey<ManifestFormState>();
    await pumpForm(tester, manifest, key: key);
    await tester.enterText(find.byKey(const ValueKey('field-accent')), 'orange');
    await tester.enterText(find.byKey(const ValueKey('field-panel.start')), 'later');
    await tester.pumpAndSettle();
    final errors = key.currentState!.validate();
    expect(errors['accent'], contains('hex colour'));
    expect(errors['panel.start'], contains('1:30'));
    await tester.enterText(find.byKey(const ValueKey('field-panel.start')), '1:30');
    await tester.pumpAndSettle();
    expect(key.currentState!.validate().containsKey('panel.start'), isFalse);
  });

  testWidgets('a server error lands under its own field', (tester) async {
    await pumpForm(tester, manifest, serverErrors: {'accent': 'Accent must be a hex colour'});
    expect(find.text('Accent must be a hex colour'), findsOneWidget);
  });

  testWidgets('labels follow the language asked for', (tester) async {
    await pumpForm(tester, manifest, arabic: true);
    expect(find.textContaining('الإطار'), findsOneWidget);
    expect(find.text('2. Frame'), findsNothing);
  });

  testWidgets('the picker disables coming soon and reports a choice', (tester) async {
    final chosen = <int>[];
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: TemplatePicker(
          arabic: false,
          selectedId: 3,
          onSelect: (template) => chosen.add(template.id),
          templates: const [
            TemplateInfo(id: 3, name: 'Template 3', desc: 'frames', comingSoon: false),
            TemplateInfo(id: 4, name: 'Template 4', desc: '', comingSoon: true),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Coming soon'), findsWidgets);
    await tester.tap(find.byKey(const ValueKey('template-4')));
    await tester.pumpAndSettle();
    expect(chosen, isEmpty);
    await tester.tap(find.byKey(const ValueKey('template-3')));
    await tester.pumpAndSettle();
    expect(chosen, [3]);
  });
}
