// The history screen: what ran, what is running, what failed, and the two things a person wants from either.
import 'package:flutter/material.dart';

import '../captions/captions_service.dart' show JobPhase, JobState;
import '../render/render_service.dart';
import 'history_service.dart';

class HistoryScreen extends StatefulWidget {
  const HistoryScreen({
    super.key,
    required this.history,
    required this.render,
    required this.projectId,
    this.arabic = false,
  });

  final HistoryApi history;
  final RenderApi render;
  final String projectId;
  final bool arabic;

  @override
  State<HistoryScreen> createState() => _HistoryScreenState();
}

class _HistoryScreenState extends State<HistoryScreen> {
  final List<HistoryEntry> _entries = [];
  bool _loading = true;
  String? _error;

  String _t(String en, String ar) => widget.arabic ? ar : en;

  late final HistoryActions _actions = HistoryActions(history: widget.history, render: widget.render);

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final jobs = await widget.history.list();
      if (!mounted) return;
      setState(() {
        _entries
          ..clear()
          ..addAll([for (final job in jobs) HistoryEntry(job: job)]);
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = '$error';
      });
    }
  }

  void _replace(String jobId, {JobState? job, bool? busy}) {
    final index = _entries.indexWhere((entry) => entry.id == jobId);
    if (index < 0) return;
    setState(() => _entries[index] = _entries[index].copyWith(job: job, busy: busy));
  }

  Future<void> _cancel(HistoryEntry entry) async {
    _replace(entry.id, busy: true);
    try {
      await widget.history.cancel(entry.id);
      _replace(entry.id,
          job: JobState(id: entry.id, phase: JobPhase.canceled, progress: entry.job.progress), busy: false);
    } catch (error) {
      _replace(entry.id, busy: false);
      if (mounted) setState(() => _error = '$error');
    }
  }

  Future<void> _retry(HistoryEntry entry) async {
    _replace(entry.id, busy: true);
    try {
      final job = await _actions.retry(entry, widget.projectId);
      if (!mounted) return;
      _replace(entry.id, busy: false);
      if (job != null) setState(() => _entries.insert(0, HistoryEntry(job: job)));
    } catch (error) {
      _replace(entry.id, busy: false);
      if (mounted) setState(() => _error = '$error');
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(_t('History', 'السجل')),
        actions: [
          IconButton(
            key: const ValueKey('history-refresh'),
            onPressed: _loading ? null : _load,
            icon: const Icon(Icons.refresh),
            tooltip: _t('Refresh', 'تحديث'),
          ),
        ],
      ),
      body: Column(
        children: [
          if (_error != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
            ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _entries.isEmpty
                    ? Center(child: Text(_t('Nothing has run yet.', 'مفيش حاجة اشتغلت لسه.')))
                    : ListView.builder(
                        key: const ValueKey('history-list'),
                        itemCount: _entries.length,
                        itemBuilder: (context, index) {
                          final entry = _entries[index];
                          final job = entry.job;
                          return Card(
                            margin: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                            child: Padding(
                              padding: const EdgeInsets.all(12),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  Row(
                                    children: [
                                      Expanded(
                                        child: Text(
                                          '${job.phase.name} - ${entry.id.length > 8 ? entry.id.substring(0, 8) : entry.id}',
                                          style: theme.textTheme.titleSmall,
                                        ),
                                      ),
                                      if (entry.canCancel)
                                        TextButton(
                                          key: ValueKey('history-cancel-${entry.id}'),
                                          onPressed: entry.busy ? null : () => _cancel(entry),
                                          child: Text(_t('Cancel', 'إلغاء')),
                                        ),
                                      if (entry.canRetry)
                                        TextButton(
                                          key: ValueKey('history-retry-${entry.id}'),
                                          onPressed: entry.busy ? null : () => _retry(entry),
                                          child: Text(_t('Run again', 'شغّل تاني')),
                                        ),
                                    ],
                                  ),
                                  if (job.phase == JobPhase.running)
                                    Padding(
                                      padding: const EdgeInsets.only(top: 4),
                                      child: LinearProgressIndicator(value: job.progress),
                                    ),
                                  if (job.message.isNotEmpty)
                                    Text(job.message, style: theme.textTheme.labelSmall),
                                  if (job.error.isNotEmpty)
                                    Text(job.error,
                                        style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.error)),
                                ],
                              ),
                            ),
                          );
                        },
                      ),
          ),
        ],
      ),
    );
  }
}
