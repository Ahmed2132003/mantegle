// What a person gets when the render finishes: the file, and the three things they can do with it.
import 'package:flutter/material.dart';

import 'download_service.dart';
import 'share_service.dart';

class RenderResultScreen extends StatefulWidget {
  const RenderResultScreen({
    super.key,
    required this.share,
    required this.download,
    required this.filePath,
    this.title = 'Your video is ready',
    this.arabic = false,
  });

  final ShareService share;
  final ResumableDownload download;

  /// Where the finished file lives on the phone.
  final String filePath;
  final String title;
  final bool arabic;

  @override
  State<RenderResultScreen> createState() => _RenderResultScreenState();
}

class _RenderResultScreenState extends State<RenderResultScreen> {
  double _progress = 1;
  bool _downloading = false;
  String? _error;
  String? _done;

  String _t(String en, String ar) => widget.arabic ? ar : en;

  Future<void> _save() async {
    setState(() => _error = null);
    try {
      await widget.share.saveToGallery(widget.filePath);
      if (mounted) setState(() => _done = _t('Saved to your gallery.', 'اتحفظ في الجاليري.'));
    } catch (error) {
      if (mounted) setState(() => _error = '$error');
    }
  }

  Future<void> _share() async {
    setState(() => _error = null);
    try {
      await widget.share.shareFile(widget.filePath, text: _t('Made with Mantegle', 'معمول بـ منتجلي'));
    } catch (error) {
      if (mounted) setState(() => _error = '$error');
    }
  }

  Future<void> _download() async {
    setState(() {
      _downloading = true;
      _error = null;
    });
    widget.download.onProgress = (value) {
      if (mounted) setState(() => _progress = value);
    };
    try {
      await widget.download.run(widget.filePath);
      if (mounted) setState(() => _done = _t('Downloaded.', 'اتنزّل.'));
    } catch (error) {
      if (mounted) setState(() => _error = '$error');
    } finally {
      if (mounted) setState(() => _downloading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_downloading)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: LinearProgressIndicator(key: const ValueKey('result-progress'), value: _progress),
              ),
            FilledButton.icon(
              key: const ValueKey('result-download'),
              onPressed: _downloading ? null : _download,
              icon: const Icon(Icons.download),
              label: Text(_t('Download again', 'نزّل تاني')),
            ),
            const SizedBox(height: 8),
            FilledButton.tonalIcon(
              key: const ValueKey('result-gallery'),
              onPressed: _save,
              icon: const Icon(Icons.photo_library),
              label: Text(_t('Save to gallery', 'حفظ في الجاليري')),
            ),
            const SizedBox(height: 8),
            FilledButton.tonalIcon(
              key: const ValueKey('result-share'),
              onPressed: _share,
              icon: const Icon(Icons.share),
              label: Text(_t('Share', 'مشاركة')),
            ),
            if (_done != null)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(_done!, key: const ValueKey('result-done')),
              ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(_error!,
                    key: const ValueKey('result-error'), style: TextStyle(color: theme.colorScheme.error)),
              ),
          ],
        ),
      ),
    );
  }
}
