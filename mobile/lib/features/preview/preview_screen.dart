// The preview screen: drag to scrub, watch the frame follow, and play the proxy when it is ready.
//
// The screen owns nothing clever. Scrubbing is debounced and cached by [PreviewController], and a still that arrives late
// cannot overwrite a newer one, so the picture always matches the finger.
import 'package:flutter/material.dart';

import 'preview_service.dart';
import 'proxy_player.dart';

class PreviewScreen extends StatefulWidget {
  const PreviewScreen({
    super.key,
    required this.api,
    required this.cfg,
    this.duration = 10,
    this.assetId,
    this.arabic = false,
  });

  final PreviewApi api;
  final Map<String, dynamic> cfg;

  /// How long the scrubber is, in seconds: the clip's duration once it is known.
  final double duration;

  /// The asset to make a proxy of, when there is one to play.
  final String? assetId;
  final bool arabic;

  @override
  State<PreviewScreen> createState() => _PreviewScreenState();
}

class _PreviewScreenState extends State<PreviewScreen> {
  late final PreviewController _controller;
  String? _proxyUrl;
  String? _proxyError;
  bool _proxyLoading = false;

  String _t(String en, String ar) => widget.arabic ? ar : en;

  @override
  void initState() {
    super.initState();
    _controller = PreviewController(api: widget.api, cfg: widget.cfg)..onChanged = _rebuild;
    _controller.loadNow(0);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _rebuild() {
    if (mounted) setState(() {});
  }

  Future<void> _play() async {
    final asset = widget.assetId;
    if (asset == null) return;
    setState(() {
      _proxyLoading = true;
      _proxyError = null;
    });
    try {
      final url = await widget.api.proxy(asset);
      if (!mounted) return;
      setState(() {
        _proxyUrl = url;
        _proxyLoading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _proxyLoading = false;
        _proxyError = '$error';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final max = widget.duration <= 0 ? 0.1 : widget.duration;
    return Scaffold(
      appBar: AppBar(title: Text(_t('Preview', 'المعاينة'))),
      body: Column(
        children: [
          Expanded(child: Center(child: _frame(theme))),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(
              children: [
                Text(_format(_controller.time), style: theme.textTheme.labelMedium),
                Expanded(
                  child: Slider(
                    key: const ValueKey('preview-scrubber'),
                    min: 0,
                    max: max,
                    value: _controller.time.clamp(0, max),
                    onChanged: _controller.scrubTo,
                    onChangeEnd: (value) => _controller.loadNow(value),
                  ),
                ),
                Text(_format(widget.duration), style: theme.textTheme.labelMedium),
              ],
            ),
          ),
          if (widget.assetId != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (_proxyUrl == null)
                    FilledButton.tonalIcon(
                      key: const ValueKey('preview-play'),
                      onPressed: _proxyLoading ? null : _play,
                      icon: const Icon(Icons.play_arrow),
                      label: Text(_proxyLoading
                          ? _t('Preparing...', 'جاري التحضير...')
                          : _t('Play the clip', 'شغّل الفيديو')),
                    )
                  else
                    SizedBox(height: 220, child: ProxyPlayer(url: _proxyUrl!, autoPlay: true)),
                  if (_proxyError != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(_proxyError!, style: TextStyle(color: theme.colorScheme.error)),
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _frame(ThemeData theme) {
    final frame = _controller.frame;
    if (_controller.error != null) {
      return Padding(
        padding: const EdgeInsets.all(24),
        child: Text(_controller.error!,
            textAlign: TextAlign.center, style: TextStyle(color: theme.colorScheme.error)),
      );
    }
    if (frame == null) {
      return _controller.loading
          ? const CircularProgressIndicator()
          : Text(_t('No frame yet.', 'مفيش فريم لسه.'));
    }
    return Stack(
      alignment: Alignment.topRight,
      children: [
        Image.memory(frame, key: const ValueKey('preview-frame'), gaplessPlayback: true),
        if (_controller.loading)
          const Padding(
            padding: EdgeInsets.all(8),
            child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
          ),
      ],
    );
  }

  static String _format(double seconds) {
    final total = seconds.round();
    return '${total ~/ 60}:${(total % 60).toString().padLeft(2, '0')}';
  }
}
