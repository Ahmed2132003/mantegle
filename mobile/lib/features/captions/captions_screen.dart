// The caption editor: the cues, the words, the auto-caption job, and the style the render will use.
import 'package:flutter/material.dart';

import 'captions_service.dart';

/// Styles the engine can apply to a caption block; the screen only chooses one and reports it.
const List<String> captionStyles = ['default', 'bold', 'karaoke'];

class CaptionsScreen extends StatefulWidget {
  const CaptionsScreen({
    super.key,
    required this.api,
    this.assetId,
    this.arabic = false,
    this.onStyleChanged,
  });

  final CaptionsApi api;

  /// The video to transcribe, when there is one.
  final String? assetId;
  final bool arabic;
  final ValueChanged<String>? onStyleChanged;

  @override
  State<CaptionsScreen> createState() => _CaptionsScreenState();
}

class _CaptionsScreenState extends State<CaptionsScreen> {
  final List<CaptionCue> _cues = [];
  final Map<int, TextEditingController> _controllers = {};
  bool _loading = true;
  bool _saving = false;
  String? _error;
  String _style = captionStyles.first;
  CaptionJobPoller? _poller;
  static const String _language = '';

  String _t(String en, String ar) => widget.arabic ? ar : en;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _poller?.stop();
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final cues = await widget.api.load();
      if (!mounted) return;
      setState(() {
        _replace(cues);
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

  void _replace(List<CaptionCue> cues) {
    _cues
      ..clear()
      ..addAll(cues);
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    _controllers.clear();
    for (var i = 0; i < _cues.length; i++) {
      _controllers[i] = TextEditingController(text: _cues[i].text);
    }
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final kept = await widget.api.save(_cues, language: _language);
      if (!mounted) return;
      setState(() {
        _replace(kept);
        _saving = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = '$error';
      });
    }
  }

  Future<void> _transcribe() async {
    final asset = widget.assetId;
    if (asset == null) return;
    setState(() => _error = null);
    try {
      final jobId = await widget.api.startTranscription(asset);
      final poller = CaptionJobPoller(api: widget.api, jobId: jobId);
      poller.onChanged = () {
        if (!mounted) return;
        final cues = poller.cues;
        setState(() {
          if (cues != null) _replace(cues);
          if (poller.error != null) _error = poller.error;
        });
      };
      _poller = poller;
      await poller.start();
      if (!mounted) return;
      final state = poller.state;
      setState(() {
        if (state != null && state.phase == JobPhase.failed) {
          _error = state.error.isEmpty ? _t('The transcription failed.', 'التفريغ فشل.') : state.error;
        }
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = '$error');
    }
  }

  void _editText(int index, String text) {
    if (index < 0 || index >= _cues.length) return;
    setState(() => _cues[index] = _cues[index].copyWith(text: text));
  }

  void _removeCue(int index) {
    setState(() {
      _cues.removeAt(index);
      for (final controller in _controllers.values) {
        controller.dispose();
      }
      _controllers.clear();
      for (var i = 0; i < _cues.length; i++) {
        _controllers[i] = TextEditingController(text: _cues[i].text);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final poller = _poller;
    final state = poller?.state;
    return Scaffold(
      appBar: AppBar(
        title: Text(_t('Captions', 'الكابشن')),
        actions: [
          IconButton(
            key: const ValueKey('captions-save'),
            onPressed: _saving || _loading ? null : _save,
            icon: _saving
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.save),
            tooltip: _t('Save', 'حفظ'),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: Row(
              children: [
                Expanded(
                  child: DropdownButtonFormField<String>(
                    key: const ValueKey('captions-style'),
                    value: _style,
                    decoration: InputDecoration(labelText: _t('Style', 'الستايل')),
                    items: [
                      for (final style in captionStyles) DropdownMenuItem(value: style, child: Text(style)),
                    ],
                    onChanged: (value) {
                      if (value == null) return;
                      setState(() => _style = value);
                      widget.onStyleChanged?.call(value);
                    },
                  ),
                ),
                const SizedBox(width: 12),
                FilledButton.tonalIcon(
                  key: const ValueKey('captions-auto'),
                  onPressed: widget.assetId == null || (poller?.running ?? false) ? null : _transcribe,
                  icon: const Icon(Icons.auto_awesome),
                  label: Text(_t('Auto captions', 'كابشن تلقائي')),
                ),
              ],
            ),
          ),
          if (poller?.running ?? false)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  LinearProgressIndicator(
                    key: const ValueKey('captions-progress'),
                    value: state != null && state.phase == JobPhase.running ? state.progress : null,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    state == null
                        ? _t('Queueing...', 'جاري الطابور...')
                        : '${state.phase.name}${state.message.isEmpty ? '' : ' - ${state.message}'}',
                    style: theme.textTheme.labelSmall,
                  ),
                ],
              ),
            ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
            ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _cues.isEmpty
                    ? Center(child: Text(_t('No captions yet.', 'مفيش كابشن لسه.')))
                    : ListView.builder(
                        key: const ValueKey('captions-list'),
                        itemCount: _cues.length,
                        itemBuilder: (context, index) {
                          final cue = _cues[index];
                          return Card(
                            margin: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                            child: Padding(
                              padding: const EdgeInsets.all(12),
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  SizedBox(
                                    width: 84,
                                    child: Text('${_clock(cue.start)}\n${_clock(cue.end)}',
                                        style: theme.textTheme.labelSmall),
                                  ),
                                  Expanded(
                                    child: TextField(
                                      key: ValueKey('cue-text-$index'),
                                      controller: _controllers[index],
                                      minLines: 1,
                                      maxLines: 4,
                                      decoration: InputDecoration(
                                        isDense: true,
                                        errorText: cue.isValid ? null : _t('Needs words', 'محتاج كلام'),
                                      ),
                                      onChanged: (text) => _editText(index, text),
                                    ),
                                  ),
                                  IconButton(
                                    key: ValueKey('cue-remove-$index'),
                                    onPressed: () => _removeCue(index),
                                    icon: const Icon(Icons.close),
                                    tooltip: _t('Remove', 'حذف'),
                                  ),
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

  static String _clock(double seconds) {
    final total = seconds.round();
    return '${total ~/ 60}:${(total % 60).toString().padLeft(2, '0')}';
  }
}
