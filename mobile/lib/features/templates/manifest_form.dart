// The form the manifest describes, built at runtime.
//
// One widget per field type, the group's gate, and the field's own visibleIf. The form keeps a flat map of path -> value,
// so a field is found by the same path the server validates against: if the form shows `frame.color`, the check that
// comes back names `frame.color`.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'templates_service.dart';

/// A form built from a [TemplateManifest].
///
/// Give it a [GlobalKey] of type `GlobalKey<ManifestFormState>` to read [ManifestFormState.values] or to call
/// [ManifestFormState.validate] before uploading anything.
class ManifestForm extends StatefulWidget {
  const ManifestForm({
    super.key,
    required this.manifest,
    this.initialValues,
    this.onChanged,
    this.onPickMedia,
    this.serverErrors = const {},
    this.arabic,
  });

  final TemplateManifest manifest;
  final Map<String, Object?>? initialValues;
  final ValueChanged<Map<String, Object?>>? onChanged;
  final ValueChanged<ManifestField>? onPickMedia;
  final Map<String, String> serverErrors;

  /// Which language the labels are asked for; null means the app's direction.
  final bool? arabic;

  @override
  State<ManifestForm> createState() => ManifestFormState();
}

class ManifestFormState extends State<ManifestForm> {
  final Map<String, Object?> _values = {};
  final Map<String, TextEditingController> _controllers = {};
  final Map<String, String> _localErrors = {};

  @override
  void initState() {
    super.initState();
    _values.addAll(widget.manifest.defaults());
    final initial = widget.initialValues;
    if (initial != null) _values.addAll(initial);
  }

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  /// Every value the form holds, by manifest path.
  Map<String, Object?> get values => Map<String, Object?>.unmodifiable(_values);

  bool get _arabic => widget.arabic ?? Directionality.of(context) == TextDirection.rtl;

  /// Check what can be checked without the server: ranges, list length, colours and times.
  /// Returns path -> message; an empty map means the form is ready to be checked by the server.
  Map<String, String> validate() {
    final errors = <String, String>{};
    for (final group in widget.manifest.groups) {
      if (!group.isOpen(_values)) continue;
      for (final field in group.fields) {
        final rule = field.visibleIf;
        if (rule != null && !rule.matches(_values)) continue;
        final message = _check(field);
        if (message != null) errors[field.path] = message;
      }
    }
    setState(() {
      _localErrors
        ..clear()
        ..addAll(errors);
    });
    return errors;
  }

  String? _check(ManifestField field) {
    final value = _values[field.path];
    final label = field.label(arabic: _arabic);
    switch (field.type) {
      case 'number':
        if (value == null || value == '') return null;
        final number = value is num ? value.toDouble() : double.tryParse('$value');
        if (number == null) return '$label: a number is needed.';
        if (field.min != null && number < field.min!) return '$label: at least ${_short(field.min!)}.';
        if (field.max != null && number > field.max!) return '$label: at most ${_short(field.max!)}.';
      case 'time':
        if (value == null || '$value'.trim().isEmpty) return null;
        final seconds = _seconds(value);
        if (seconds == null) return '$label: seconds or a time like 1:30.';
        if (field.min != null && seconds < field.min!) return '$label: not before ${_short(field.min!)}s.';
        if (field.max != null && seconds > field.max!) return '$label: not after ${_short(field.max!)}s.';
      case 'color':
        if (value == null || '$value'.trim().isEmpty) return null;
        if (!_hex.hasMatch('$value'.trim())) return '$label: a hex colour like #F56D1F.';
      case 'list':
        if (value == null) return null;
        final items = _items(value);
        if (field.max != null && items.length > field.max!) return '$label: at most ${_short(field.max!)} items.';
        if (field.min != null && items.length < field.min!) return '$label: at least ${_short(field.min!)} items.';
      case 'enum':
        final text = value == null ? '' : '$value';
        if (field.options.isNotEmpty && text.isNotEmpty && !field.options.contains(text)) {
          return '$label: pick one of ${field.options.join(', ')}.';
        }
    }
    return null;
  }

  static final RegExp _hex = RegExp(r'^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$');

  static String _short(double value) => value == value.roundToDouble() ? '${value.round()}' : '$value';

  static double? _seconds(Object? value) {
    if (value is num) return value.toDouble();
    final text = '$value'.trim();
    if (text.isEmpty) return null;
    if (!RegExp(r'^\d+(:\d{1,2}){0,2}$').hasMatch(text)) return null;
    var total = 0.0;
    for (final part in text.split(':')) {
      total = total * 60 + double.parse(part);
    }
    return total;
  }

  static List<String> _items(Object? value) {
    if (value is List) return value.map((item) => '$item').toList(growable: false);
    return '$value'
        .split(',')
        .map((item) => item.trim())
        .where((item) => item.isNotEmpty)
        .toList(growable: false);
  }

  void _set(ManifestField field, Object? value) {
    setState(() {
      if (value == null || (value is String && value.isEmpty)) {
        _values.remove(field.path);
      } else {
        _values[field.path] = value;
      }
    });
    widget.onChanged?.call(values);
  }

  TextEditingController _controller(ManifestField field) {
    return _controllers.putIfAbsent(field.path, () {
      final value = _values[field.path];
      final text = value is List ? value.join(', ') : (value ?? '').toString();
      return TextEditingController(text: text);
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final groups = widget.manifest.groups.toList()..sort((a, b) => a.number.compareTo(b.number));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final group in groups)
          Card(
            margin: const EdgeInsets.only(bottom: 12),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('${group.number}. ${group.label(arabic: _arabic)}', style: theme.textTheme.titleMedium),
                  const SizedBox(height: 4),
                  ..._groupFields(group),
                ],
              ),
            ),
          ),
      ],
    );
  }

  List<Widget> _groupFields(ManifestGroup group) {
    final widgets = <Widget>[];
    final gateField = group.gateField;
    if (gateField != null) {
      widgets.add(_field(gateField));
    }
    if (!group.isOpen(_values)) return widgets;
    for (final field in group.fields) {
      if (field.path == group.gate) continue;
      final rule = field.visibleIf;
      if (rule != null && !rule.matches(_values)) continue;
      widgets.add(_field(field));
    }
    return widgets;
  }

  Widget _field(ManifestField field) {
    final label = field.label(arabic: _arabic);
    final error = _localErrors[field.path] ?? widget.serverErrors[field.path];
    final value = _values[field.path];
    switch (field.type) {
      case 'bool':
        return SwitchListTile(
          key: ValueKey('field-${field.path}'),
          contentPadding: EdgeInsets.zero,
          title: Text(label),
          value: value == true,
          onChanged: (on) => _set(field, on),
        );
      case 'enum':
        final current = value == null || !field.options.contains('$value') ? null : '$value';
        return Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: DropdownButtonFormField<String>(
            key: ValueKey('field-${field.path}'),
            value: current,
            decoration: InputDecoration(labelText: label, errorText: error),
            items: [
              for (final option in field.options) DropdownMenuItem(value: option, child: Text(option)),
            ],
            onChanged: (picked) => _set(field, picked),
          ),
        );
      case 'media':
        final chosen = value == null ? '' : '$value';
        return ListTile(
          key: ValueKey('field-${field.path}'),
          contentPadding: EdgeInsets.zero,
          title: Text(label),
          subtitle: Text(chosen.isEmpty ? '-' : chosen),
          trailing: widget.onPickMedia == null ? null : const Icon(Icons.folder_open),
          onTap: widget.onPickMedia == null ? null : () => widget.onPickMedia!(field),
        );
      case 'number':
        return _text(field, label, error,
            keyboard: const TextInputType.numberWithOptions(decimal: true, signed: true),
            allow: RegExp(r'[0-9eE+\-.]'));
      case 'color':
        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: _text(field, label, error)),
            const SizedBox(width: 8),
            _swatch(value),
          ],
        );
      case 'time':
        return _text(field, label, error, hint: '1:30');
      default:
        return _text(field, label, error, helper: field.type == 'list' ? 'Separate items with commas' : null);
    }
  }

  Widget _swatch(Object? value) {
    final text = value == null ? '' : '$value'.trim();
    Color? color;
    if (_hex.hasMatch(text)) {
      var hex = text.replaceAll('#', '');
      if (hex.length == 3) hex = hex.split('').map((c) => '$c$c').join();
      color = Color(int.parse('FF$hex', radix: 16));
    }
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Container(
        width: 32,
        height: 32,
        decoration: BoxDecoration(
          color: color ?? Theme.of(context).colorScheme.surfaceContainerHighest,
          border: Border.all(color: Theme.of(context).colorScheme.outlineVariant),
          borderRadius: BorderRadius.circular(6),
        ),
      ),
    );
  }

  Widget _text(ManifestField field, String label, String? error,
      {TextInputType? keyboard, String? hint, String? helper, RegExp? allow}) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: TextFormField(
        key: ValueKey('field-${field.path}'),
        controller: _controller(field),
        keyboardType: keyboard,
        inputFormatters: allow == null ? null : [FilteringTextInputFormatter.allow(allow)],
        decoration: InputDecoration(
          labelText: label,
          hintText: hint,
          helperText: helper,
          errorText: error,
        ),
        onChanged: (text) {
          if (field.type == 'number') {
            _set(field, double.tryParse(text.trim()) ?? (text.trim().isEmpty ? null : text.trim()));
          } else if (field.type == 'list') {
            _set(field, _items(text));
          } else {
            _set(field, text);
          }
        },
      ),
    );
  }
}
