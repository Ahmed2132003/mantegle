// The template catalogue and manifest parsing, and the paths the form and the server both use.
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/features/templates/templates_service.dart';

Map<String, dynamic> manifestJson() => {
      'manifest_version': 1,
      'template_id': 3,
      'key': 't3',
      'name_ar': 'قالب ٣',
      'name_en': 'Template 3',
      'groups': [
        {
          'id': 'video',
          'number': 1,
          'label_ar': 'الفيديو',
          'label_en': 'Video',
          'scope': 'job',
          'fields': [
            {'path': 'video', 'type': 'media', 'label_ar': 'الملف', 'label_en': 'Video file', 'default': ''},
            {'path': 'captions[].srt', 'type': 'media', 'label_ar': 'الترجمة', 'label_en': 'SRT', 'default': ''},
          ],
        },
        {
          'id': 'frame',
          'number': 2,
          'label_ar': 'الإطار',
          'label_en': 'Frame',
          'scope': 'template',
          'gate': 'frame.on',
          'fields': [
            {'path': 'frame.on', 'type': 'bool', 'label_ar': 'تشغيل', 'label_en': 'Frame on', 'default': true},
            {
              'path': 'frame.style',
              'type': 'enum',
              'label_ar': 'الشكل',
              'label_en': 'Style',
              'default': 'skewed',
              'options': ['skewed', 'straight'],
            },
            {
              'path': 'frame.skew',
              'type': 'number',
              'label_ar': 'الميل',
              'label_en': 'Skew',
              'default': 1.0,
              'min': 0,
              'max': 1.5,
              'visibleIf': {'path': 'frame.style', 'eq': 'skewed'},
            },
            {
              'path': 'roles',
              'type': 'list',
              'label_ar': 'الأدوار',
              'label_en': 'Roles',
              'default': ['one', 'two'],
              'max': 3,
            },
            {
              'path': 'panel.start',
              'type': 'time',
              'label_ar': 'البداية',
              'label_en': 'Start',
              'default': null,
              'min': 0,
            },
            {'path': 'accent', 'type': 'color', 'label_ar': 'اللون', 'label_en': 'Accent', 'default': '#F56D1F'},
          ],
        },
      ],
    };

void main() {
  test('a manifest parses into groups, fields and defaults', () {
    final manifest = TemplateManifest.fromJson(manifestJson());
    expect(manifest.templateId, 3);
    expect(manifest.key, 't3');
    expect(manifest.groups, hasLength(2));
    expect(manifest.fields, hasLength(8));
    expect(manifest.name(arabic: false), 'Template 3');
    final frame = manifest.groups[1];
    expect(frame.gate, 'frame.on');
    expect(frame.gateField?.type, 'bool');
    expect(manifest.defaults(), {
      'video': '',
      'captions[].srt': '',
      'frame.on': true,
      'frame.style': 'skewed',
      'frame.skew': 1.0,
      'roles': ['one', 'two'],
      'accent': '#F56D1F',
    });
  });

  test('labels fall back to the other language and then to the path', () {
    final field = ManifestField.fromJson({
      'path': 'frame.skew',
      'type': 'number',
      'label_ar': '',
      'label_en': 'Skew',
    });
    expect(field.label(arabic: true), 'Skew');
    final bare = ManifestField.fromJson({'path': 'x.y', 'type': 'text', 'label_ar': '', 'label_en': ''});
    expect(bare.label(arabic: false), 'x.y');
  });

  test('visibleIf reads eq, ne, in, all and any', () {
    final values = <String, Object?>{'frame.style': 'skewed', 'frame.on': true};
    expect(VisibleIf.fromJson({'path': 'frame.style', 'eq': 'skewed'})!.matches(values), isTrue);
    expect(VisibleIf.fromJson({'path': 'frame.style', 'eq': 'straight'})!.matches(values), isFalse);
    expect(VisibleIf.fromJson({'path': 'frame.style', 'ne': 'straight'})!.matches(values), isTrue);
    expect(VisibleIf.fromJson({'path': 'frame.style', 'in': ['skewed', 'straight']})!.matches(values), isTrue);
    expect(
      VisibleIf.fromJson({
        'all': [
          {'path': 'frame.on', 'eq': true},
          {'path': 'frame.style', 'eq': 'skewed'},
        ],
      })!.matches(values),
      isTrue,
    );
    expect(
      VisibleIf.fromJson({
        'any': [
          {'path': 'frame.on', 'eq': false},
          {'path': 'frame.style', 'eq': 'skewed'},
        ],
      })!.matches(values),
      isTrue,
    );
    expect(VisibleIf.fromJson('nonsense'), isNull);
  });

  test('a gate closes its group', () {
    final manifest = TemplateManifest.fromJson(manifestJson());
    final frame = manifest.groups[1];
    expect(frame.isOpen({'frame.on': true}), isTrue);
    expect(frame.isOpen({'frame.on': false}), isFalse);
    expect(frame.isOpen(const {}), isFalse);
  });

  test('toCfg nests template values under the key and leaves job values on top', () {
    final manifest = TemplateManifest.fromJson(manifestJson());
    final cfg = manifest.toCfg({
      'video': 'a.mp4',
      'captions[].srt': 'a.srt',
      'frame.style': 'straight',
      'accent': '#000000',
      'roles': ['one'],
    });
    expect(cfg['template'], 3);
    expect(cfg['video'], 'a.mp4');
    expect(cfg['captions'], [
      {'srt': 'a.srt'},
    ]);
    expect(cfg['t3'], {
      'frame': {'style': 'straight'},
      'accent': '#000000',
      'roles': ['one'],
    });
  });

  test('the two job basics the manifest does not declare are passed in, not invented', () {
    final manifest = TemplateManifest.fromJson(manifestJson());
    final cfg = manifest.toCfg({'frame.style': 'straight'}, canvas: [1080, 1920], video: 'asset-1');
    expect(cfg['canvas'], [1080, 1920]);
    expect(cfg['video'], 'asset-1');
    final bare = manifest.toCfg({'frame.style': 'straight'});
    expect(bare.containsKey('canvas'), isFalse);
    expect(bare.containsKey('video'), isFalse);
  });

  test('readPath and writePath agree on dotted and list paths', () {
    final values = <String, dynamic>{};
    writePath(values, 'frame.color', '#fff');
    writePath(values, 'captions[].srt', 'a.srt');
    expect(values, {
      'frame': {'color': '#fff'},
      'captions': [
        {'srt': 'a.srt'},
      ],
    });
    expect(readPath(values, 'frame.color'), '#fff');
    expect(readPath(values, 'captions[].srt'), 'a.srt');
    expect(readPath(values, 'frame.nothing'), isNull);
  });

  test('the catalogue, the manifest and a check all parse', () {
    final info = TemplateInfo.fromJson({'id': 5, 'name': 'Template 4', 'desc': 'd', 'coming_soon': false});
    expect(info.id, 5);
    expect(info.comingSoon, isFalse);
    final check = CfgCheck.fromJson({
      'ok': false,
      'engine_checked': true,
      'issues': [
        {'path': 'accent', 'code': 'WRONG_TYPE', 'message': 'Accent must be a hex colour', 'severity': 'error'},
        {'path': 'made_up', 'code': 'UNKNOWN_FIELD', 'message': 'not a field', 'severity': 'warning'},
      ],
    });
    expect(check.ok, isFalse);
    expect(check.engineChecked, isTrue);
    expect(check.errors, hasLength(1));
    expect(check.byPath, {'accent': 'Accent must be a hex colour'});
  });
}
