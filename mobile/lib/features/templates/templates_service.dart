// The server's template catalogue, and the manifest that describes the form for each template.
//
// The manifest is data, not code: the server hands over groups of fields with a type, a label in both languages, a
// default, a range and a visibility rule, and [ManifestForm] builds the form from that. Nothing here knows what a
// "frame skew" is, which is the point: a new template needs a new manifest, not a new screen.
import '../../core/api.dart';

/// One template as `GET /api/templates/` returns it.
class TemplateInfo {
  const TemplateInfo({required this.id, required this.name, required this.desc, required this.comingSoon});

  factory TemplateInfo.fromJson(Map<String, dynamic> json) => TemplateInfo(
        id: json['id'] as int,
        name: json['name'] as String? ?? '',
        desc: json['desc'] as String? ?? '',
        comingSoon: json['coming_soon'] as bool? ?? false,
      );

  final int id;
  final String name;
  final String desc;
  final bool comingSoon;
}

/// One field of a manifest: what to ask, how to ask it, and when to hide it.
class ManifestField {
  const ManifestField({
    required this.path,
    required this.type,
    required this.labelAr,
    required this.labelEn,
    this.defaultValue,
    this.min,
    this.max,
    this.options = const [],
    this.visibleIf,
    this.advanced,
  });

  factory ManifestField.fromJson(Map<String, dynamic> json) => ManifestField(
        path: json['path'] as String,
        type: json['type'] as String? ?? 'text',
        labelAr: json['label_ar'] as String? ?? '',
        labelEn: json['label_en'] as String? ?? '',
        defaultValue: json['default'],
        min: (json['min'] as num?)?.toDouble(),
        max: (json['max'] as num?)?.toDouble(),
        options: (json['options'] as List?)?.map((item) => item.toString()).toList(growable: false) ?? const [],
        visibleIf: VisibleIf.fromJson(json['visibleIf']),
        advanced: json['advanced'] as String?,
      );

  final String path;
  final String type;
  final String labelAr;
  final String labelEn;
  final Object? defaultValue;
  final double? min;
  final double? max;
  final List<String> options;
  final VisibleIf? visibleIf;
  final String? advanced;

  /// The label in the app's language, with the other language and the path as fallbacks.
  String label({required bool arabic}) {
    final first = arabic ? labelAr : labelEn;
    if (first.trim().isNotEmpty) return first;
    final second = arabic ? labelEn : labelAr;
    return second.trim().isNotEmpty ? second : path;
  }

  bool get isList => path.contains('[]');
}

/// A visibility rule: `{"path": "fit", "eq": "fit"}`, or `{"all": [...]}` / `{"any": [...]}` nested up to four deep.
class VisibleIf {
  const VisibleIf._({this.path, this.op, this.value, this.all, this.any});

  static VisibleIf? fromJson(Object? json) {
    if (json is! Map) return null;
    final map = json.cast<String, dynamic>();
    final all = map['all'];
    final any = map['any'];
    if (all is List || any is List) {
      final every = (all is List ? all : const [])
          .map(VisibleIf.fromJson)
          .whereType<VisibleIf>()
          .toList(growable: false);
      final some = (any is List ? any : const [])
          .map(VisibleIf.fromJson)
          .whereType<VisibleIf>()
          .toList(growable: false);
      return VisibleIf._(all: every, any: some);
    }
    final path = map['path'];
    if (path is! String || path.isEmpty) return null;
    for (final op in const ['eq', 'ne', 'in']) {
      if (map.containsKey(op)) {
        return VisibleIf._(path: path, op: op, value: map[op]);
      }
    }
    return null;
  }

  final String? path;
  final String? op;
  final Object? value;
  final List<VisibleIf>? all;
  final List<VisibleIf>? any;

  /// Whether a field with this rule should be shown for the current [values].
  bool matches(Map<String, Object?> values) {
    final every = all;
    if (every != null && every.isNotEmpty && !every.every((rule) => rule.matches(values))) return false;
    final some = any;
    if (some != null && some.isNotEmpty && !some.any((rule) => rule.matches(values))) return false;
    if (path == null) return true;
    final current = readPath(values, path!);
    switch (op) {
      case 'eq':
        return _same(current, value);
      case 'ne':
        return !_same(current, value);
      case 'in':
        final list = value;
        return list is List && list.any((item) => _same(current, item));
      default:
        return true;
    }
  }

  static bool _same(Object? a, Object? b) {
    if (a is num && b is num) return a == b;
    return a == b;
  }
}

/// One numbered group of fields, with an optional gate: while that bool field is false the rest of the group is hidden.
class ManifestGroup {
  const ManifestGroup({
    required this.id,
    required this.number,
    required this.labelAr,
    required this.labelEn,
    required this.scope,
    required this.fields,
    this.gate,
  });

  factory ManifestGroup.fromJson(Map<String, dynamic> json) => ManifestGroup(
        id: json['id'] as String? ?? '',
        number: json['number'] as int? ?? 0,
        labelAr: json['label_ar'] as String? ?? '',
        labelEn: json['label_en'] as String? ?? '',
        scope: json['scope'] as String? ?? 'template',
        gate: json['gate'] as String?,
        fields: (json['fields'] as List? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(ManifestField.fromJson)
            .toList(growable: false),
      );

  final String id;
  final int number;
  final String labelAr;
  final String labelEn;
  final String scope;
  final String? gate;
  final List<ManifestField> fields;

  String label({required bool arabic}) {
    final first = arabic ? labelAr : labelEn;
    if (first.trim().isNotEmpty) return first;
    final second = arabic ? labelEn : labelAr;
    return second.trim().isNotEmpty ? second : id;
  }

  /// The gate field itself, when the group has one.
  ManifestField? get gateField {
    for (final field in fields) {
      if (field.path == gate) return field;
    }
    return null;
  }

  /// Whether the group is open for [values]: no gate, or the gate field is true.
  bool isOpen(Map<String, Object?> values) {
    if (gate == null) return true;
    return readPath(values, gate!) == true;
  }
}

/// A whole template's form description.
class TemplateManifest {
  const TemplateManifest({
    required this.templateId,
    required this.key,
    required this.nameAr,
    required this.nameEn,
    required this.groups,
  });

  factory TemplateManifest.fromJson(Map<String, dynamic> json) => TemplateManifest(
        templateId: json['template_id'] as int? ?? 0,
        key: json['key'] as String? ?? '',
        nameAr: json['name_ar'] as String? ?? '',
        nameEn: json['name_en'] as String? ?? '',
        groups: (json['groups'] as List? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(ManifestGroup.fromJson)
            .toList(growable: false),
      );

  final int templateId;
  final String key;
  final String nameAr;
  final String nameEn;
  final List<ManifestGroup> groups;

  String name({required bool arabic}) {
    final first = arabic ? nameAr : nameEn;
    return first.trim().isNotEmpty ? first : key;
  }

  /// Every field, in manifest order.
  Iterable<ManifestField> get fields => groups.expand((group) => group.fields);

  /// The values a fresh form starts with: every declared default, at its own path.
  Map<String, Object?> defaults() {
    final values = <String, Object?>{};
    for (final field in fields) {
      if (field.defaultValue != null) {
        values[field.path] = field.defaultValue;
      }
    }
    return values;
  }

  /// The cfg the server expects: template-scope values nested under [key], job-scope values at the top.
  ///
  /// [canvas] and [video] are the two job basics no manifest declares - the frame size and the media itself - so the
  /// screen that owns them passes them in here rather than the form inventing them.
  Map<String, dynamic> toCfg(Map<String, Object?> values, {int? templateId, List<int>? canvas, String? video}) {
    final inner = <String, dynamic>{};
    final outer = <String, dynamic>{
      'template': templateId ?? this.templateId,
      if (canvas != null) 'canvas': canvas,
      if (video != null) 'video': video,
    };
    for (final group in groups) {
      for (final field in group.fields) {
        if (!values.containsKey(field.path)) continue;
        final value = values[field.path];
        if (value == null) continue;
        if (group.scope == 'template') {
          writePath(inner, field.path, value);
        } else {
          writePath(outer, field.path, value);
        }
      }
    }
    if (inner.isNotEmpty) outer[key] = inner;
    return outer;
  }
}

/// One problem a check reported.
class CfgIssue {
  const CfgIssue({required this.path, required this.code, required this.message, required this.severity});

  factory CfgIssue.fromJson(Map<String, dynamic> json) => CfgIssue(
        path: json['path'] as String? ?? '',
        code: json['code'] as String? ?? '',
        message: json['message'] as String? ?? '',
        severity: json['severity'] as String? ?? 'error',
      );

  final String path;
  final String code;
  final String message;
  final String severity;

  bool get isError => severity == 'error';
}

/// What `POST /api/templates/<id>/check/` answers.
class CfgCheck {
  const CfgCheck({required this.ok, required this.issues, required this.engineChecked});

  factory CfgCheck.fromJson(Map<String, dynamic> json) => CfgCheck(
        ok: json['ok'] as bool? ?? false,
        engineChecked: json['engine_checked'] as bool? ?? false,
        issues: (json['issues'] as List? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(CfgIssue.fromJson)
            .toList(growable: false),
      );

  final bool ok;
  final bool engineChecked;
  final List<CfgIssue> issues;

  List<CfgIssue> get errors => issues.where((issue) => issue.isError).toList(growable: false);

  /// The first error per path, so a form can put each message under its own field.
  Map<String, String> get byPath {
    final out = <String, String>{};
    for (final issue in errors) {
      out.putIfAbsent(issue.path, () => issue.message);
    }
    return out;
  }
}

/// The catalogue calls the app makes. An interface, so the widgets are tested without a server.
abstract class TemplateApi {
  Future<List<TemplateInfo>> list();
  Future<TemplateManifest> manifest(int templateId);
  Future<CfgCheck> check(int templateId, Map<String, dynamic> cfg);
}

/// The real one, over the app's [ApiClient].
class HttpTemplateApi implements TemplateApi {
  HttpTemplateApi(this.client);

  final ApiClient client;

  @override
  Future<List<TemplateInfo>> list() async {
    final body = await client.getJsonList('/api/templates/');
    return body.map((item) => TemplateInfo.fromJson(item)).toList(growable: false);
  }

  @override
  Future<TemplateManifest> manifest(int templateId) async =>
      TemplateManifest.fromJson(await client.getJson('/api/templates/$templateId/'));

  @override
  Future<CfgCheck> check(int templateId, Map<String, dynamic> cfg) async =>
      CfgCheck.fromJson(await client.postJson('/api/templates/$templateId/check/', {'cfg': cfg}));
}

/// The value at a dotted manifest path inside a flat form map, falling back to the nested shape [writePath] builds.
Object? readPath(Map<String, Object?> values, String path) {
  if (values.containsKey(path)) return values[path];
  return _read(values, path.split('.'));
}

Object? _read(Object? node, List<String> parts) {
  if (parts.isEmpty) return node;
  if (node is! Map) return null;
  final part = parts.first;
  final isList = part.endsWith('[]');
  final name = isList ? part.substring(0, part.length - 2) : part;
  if (!node.containsKey(name)) return null;
  final value = node[name];
  if (isList) {
    if (value is! List) return null;
    for (final item in value) {
      final found = _read(item, parts.sublist(1));
      if (found != null) return found;
    }
    return null;
  }
  return _read(value, parts.sublist(1));
}

/// Write a dotted manifest path into a nested map, creating the objects on the way.
///
/// A path with `[]` (`captions[].srt`) writes into a one-item list at that point, which is what the engine expects: a
/// list of caption objects, not a key literally named `captions[].srt`.
void writePath(Map<String, dynamic> into, String path, Object? value) {
  final parts = path.split('.');
  Map<String, dynamic> current = into;
  for (var i = 0; i < parts.length; i++) {
    final part = parts[i];
    final isLast = i == parts.length - 1;
    final isList = part.endsWith('[]');
    final name = isList ? part.substring(0, part.length - 2) : part;
    if (isLast) {
      current[name] = value;
      return;
    }
    if (isList) {
      final existing = current[name];
      final list = existing is List ? existing : <dynamic>[];
      current[name] = list;
      if (list.isEmpty || list.last is! Map<String, dynamic>) {
        list.add(<String, dynamic>{});
      }
      current = list.last as Map<String, dynamic>;
    } else {
      final next = current[name];
      if (next is Map<String, dynamic>) {
        current = next;
      } else {
        final created = <String, dynamic>{};
        current[name] = created;
        current = created;
      }
    }
  }
}
