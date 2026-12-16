// A project that came from the desktop: the phone can push it back, and everything it does not understand is read-only.
import 'package:flutter/material.dart';

import 'sync_service.dart';

class DesktopProjectScreen extends StatefulWidget {
  const DesktopProjectScreen({
    super.key,
    required this.api,
    required this.projectId,
    required this.name,
    required this.version,
    required this.job,
    required this.editable,
    required this.packageBytes,
    this.arabic = false,
  });

  final ProjectSyncApi api;
  final String projectId;
  final String name;
  final int version;
  final Map<String, dynamic> job;

  /// The keys the phone's own screens can change.
  final Set<String> editable;

  /// The package this project was opened from, pushed back unchanged.
  final List<int> packageBytes;
  final bool arabic;

  @override
  State<DesktopProjectScreen> createState() => _DesktopProjectScreenState();
}

class _DesktopProjectScreenState extends State<DesktopProjectScreen> {
  late int _version = widget.version;
  bool _busy = false;
  SyncOutcome? _outcome;

  String _t(String en, String ar) => widget.arabic ? ar : en;

  Future<void> _push() async {
    setState(() {
      _busy = true;
      _outcome = null;
    });
    try {
      final outcome = await widget.api.push(widget.projectId, _version, widget.packageBytes);
      if (!mounted) return;
      setState(() {
        _outcome = outcome;
        _busy = false;
        if (outcome.kind == SyncKind.pushed) _version = outcome.version;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _outcome = SyncOutcome(kind: SyncKind.failed, detail: '$error');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final readOnly = readOnlyKeys(widget.job, editable: widget.editable);
    final outcome = _outcome;
    return Scaffold(
      appBar: AppBar(title: Text(widget.name)),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text('${_t('Version', 'إصدار')} $_version', style: theme.textTheme.titleSmall),
          const SizedBox(height: 12),
          FilledButton.icon(
            key: const ValueKey('desktop-push'),
            onPressed: _busy ? null : _push,
            icon: const Icon(Icons.cloud_upload),
            label: Text(_t('Push to cloud', 'ارفع للسحابة')),
          ),
          if (outcome != null)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Text(
                switch (outcome.kind) {
                  SyncKind.pushed => _t('Pushed as version ${outcome.version}.', 'اترفع كإصدار ${outcome.version}.'),
                  SyncKind.conflict => '${_t('Kept both copies', 'اتحفظ النسختين')}: ${outcome.detail}',
                  SyncKind.failed => outcome.detail,
                  SyncKind.imported => _t('Imported as a new project.', 'اتعمل مشروع جديد.'),
                },
                key: const ValueKey('desktop-outcome'),
                style: TextStyle(color: outcome.kind == SyncKind.failed ? theme.colorScheme.error : null),
              ),
            ),
          const SizedBox(height: 24),
          Text(_t('From the desktop', 'من الديسكتوب'), style: theme.textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(
            _t('These parts are shown as they are: the phone does not edit them.',
                'الأجزاء دي بتتعرض زي ما هي: الموبايل مش بيعدّلها.'),
            style: theme.textTheme.labelSmall,
          ),
          const SizedBox(height: 8),
          if (readOnly.isEmpty)
            Text(_t('Nothing here needs the desktop.', 'مفيش حاجة محتاجة الديسكتوب.'))
          else
            for (final key in readOnly)
              Card(
                key: ValueKey('readonly-$key'),
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  enabled: false,
                  leading: const Icon(Icons.lock_outline),
                  title: Text(key),
                  subtitle: Text(_t('read-only', 'للقراءة فقط')),
                ),
              ),
        ],
      ),
    );
  }
}
