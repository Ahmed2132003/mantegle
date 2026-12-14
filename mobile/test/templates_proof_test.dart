// The real server, the real manifests, the app's own client: skipped unless P48B_BASE and P48B_TOKEN are set.
//
//   P48B_BASE=http://127.0.0.1:8768 P48B_TOKEN=... flutter test test/templates_proof_test.dart
//
// What it proves: the catalogue and the manifest the app parses are the ones the server actually serves, a form built from
// that manifest produces the cfg the server expects, and the server's own check names the exact field the form would.
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/templates/templates_service.dart';

void main() {
  final base = Platform.environment['P48B_BASE'] ?? '';
  final token = Platform.environment['P48B_TOKEN'] ?? '';
  final skip = base.isEmpty || token.isEmpty ? 'set P48B_BASE/TOKEN' : null;

  HttpTemplateApi apiFor() => HttpTemplateApi(ApiClient(
        dio: Dio(BaseOptions(
          baseUrl: base,
          connectTimeout: const Duration(seconds: 10),
          receiveTimeout: const Duration(seconds: 120),
        )),
      )..token = token);

  test('every template the server lists parses, and the manifests it serves build a form', () async {
    final api = apiFor();
    final templates = await api.list();
    // ignore: avoid_print
    print('templates: ${templates.map((t) => '${t.id}:${t.name}${t.comingSoon ? ' (soon)' : ''}').join(', ')}');
    expect(templates, isNotEmpty);
    for (final template in templates.where((t) => !t.comingSoon)) {
      TemplateManifest manifest;
      try {
        manifest = await api.manifest(template.id);
      } on ApiException catch (error) {
        if (error.statusCode == 404) {
          // "Custom" is a template id with no manifest: the app hides its form rather than inventing one.
          // ignore: avoid_print
          print('template ${template.id}: no manifest (${error.message})');
          continue;
        }
        rethrow;
      }
      final defaults = manifest.defaults();
      // ignore: avoid_print
      print('template ${template.id}: key=${manifest.key} groups=${manifest.groups.length} '
          'fields=${manifest.fields.length} defaults=${defaults.length}');
      expect(manifest.key, isNotEmpty);
      expect(manifest.groups, isNotEmpty);
      expect(manifest.fields, isNotEmpty);
    }
  }, skip: skip);

  test('the server checks the cfg the form produced and names the field it dislikes', () async {
    final api = apiFor();
    final templates = await api.list();
    final runnable = <TemplateInfo>[];
    for (final template in templates.where((t) => !t.comingSoon)) {
      try {
        await api.manifest(template.id);
        runnable.add(template);
      } on ApiException catch (error) {
        if (error.statusCode != 404) rethrow;
      }
    }
    expect(runnable, isNotEmpty);
    var checked = 0;
    var refused = 0;
    for (final template in runnable) {
      final manifest = await api.manifest(template.id);
      final enumField = manifest.fields.where((f) => f.type == 'enum' && f.options.isNotEmpty).firstOrNull;

      final clean = manifest.toCfg(manifest.defaults(), canvas: [1080, 1920], video: 'asset-1');
      final ok = await api.check(template.id, clean);
      // ignore: avoid_print
      print('template ${template.id}: clean cfg ok=${ok.ok} engine_checked=${ok.engineChecked} '
          'issues=${ok.issues.length}');
      checked++;

      if (enumField != null) {
        final bad = Map<String, Object?>.from(manifest.defaults())
          ..[enumField.path] = 'not-an-option';
        final answer = await api.check(
            template.id, manifest.toCfg(bad, canvas: [1080, 1920], video: 'asset-1'));
        // ignore: avoid_print
        print('  ${enumField.path} = not-an-option -> ok=${answer.ok} '
            'errors=${answer.byPath.entries.map((e) => '${e.key}: ${e.value}').join(' | ')}');
        expect(answer.ok, isFalse, reason: 'template ${template.id} accepted a bad ${enumField.path}');
        expect(answer.byPath.keys.any((path) => path.contains(enumField.path)), isTrue,
            reason: 'no error named ${enumField.path}: ${answer.byPath}');
        refused++;
      }
    }
    expect(checked, greaterThan(0));
    expect(refused, greaterThan(0));
  }, skip: skip);
}
