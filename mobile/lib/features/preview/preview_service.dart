// Scrubbing a preview: ask for a still at a time, but not on every pixel of the drag.
//
// The server renders one PNG per (cfg, t) and caches it, so the app's job is to ask for as few as possible and to never
// show a frame that arrived after a newer one. That is all this file does: a debounce, a bounded cache, and a token so a
// late answer cannot overwrite a fresh one.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

import '../../core/api.dart';

/// The preview calls the app makes. An interface, so the logic below is tested without a server.
abstract class PreviewApi {
  /// One still of [cfg] at [t] seconds, as PNG bytes.
  Future<Uint8List> still(Map<String, dynamic> cfg, double t);

  /// Make (or find) the 540p proxy of [assetId]; returns the URL to play it from.
  Future<String> proxy(String assetId);
}

/// The real one, over the app's [ApiClient] and one project.
class HttpPreviewApi implements PreviewApi {
  HttpPreviewApi(this.client, this.projectId);

  final ApiClient client;
  final String projectId;

  @override
  Future<Uint8List> still(Map<String, dynamic> cfg, double t) =>
      client.postBytes('/api/projects/$projectId/preview/still/', {'cfg': cfg, 't': t});

  @override
  Future<String> proxy(String assetId) async {
    final body = await client.postJson('/api/projects/$projectId/preview/proxy/', {'asset': assetId});
    return body['url'] as String;
  }
}

/// A bounded cache of rendered stills, least recently used first out.
///
/// The key rounds the time to a quarter second: dragging across a second of video should cost four renders, not forty.
class StillCache {
  StillCache({this.limit = 24});

  final int limit;
  final Map<String, Uint8List> _frames = {};
  final List<String> _order = [];

  int get size => _frames.length;

  static String keyFor(Map<String, dynamic> cfg, double t) {
    final rounded = (t * 4).round() / 4;
    final digest = sha256.convert(utf8.encode(jsonEncode({'cfg': cfg, 't': rounded}))).toString().substring(0, 16);
    return '$rounded|$digest';
  }

  Uint8List? get(String key) {
    final frame = _frames[key];
    if (frame != null) {
      _order.remove(key);
      _order.add(key);
    }
    return frame;
  }

  void put(String key, Uint8List frame) {
    if (_frames.containsKey(key)) {
      _order.remove(key);
    }
    _frames[key] = frame;
    _order.add(key);
    while (_order.length > limit) {
      final oldest = _order.removeAt(0);
      _frames.remove(oldest);
    }
  }

  void clear() {
    _frames.clear();
    _order.clear();
  }
}

/// Drives a scrubber: [scrubTo] says where the finger is, and the controller decides when that becomes a request.
class PreviewController {
  PreviewController({
    required this.api,
    required this.cfg,
    this.debounce = const Duration(milliseconds: 120),
    StillCache? cache,
  }) : cache = cache ?? StillCache();

  final PreviewApi api;
  final Map<String, dynamic> cfg;
  final Duration debounce;
  final StillCache cache;

  double _time = 0;
  Uint8List? _frame;
  bool _loading = false;
  String? _error;
  int _token = 0;
  Timer? _pending;
  final Map<String, Future<Uint8List>> _inFlight = {};

  /// Called whenever [frame], [loading] or [error] changes.
  void Function()? onChanged;

  double get time => _time;
  Uint8List? get frame => _frame;
  bool get loading => _loading;
  String? get error => _error;

  /// How many requests actually went to the server: what the tests count.
  int requests = 0;

  void _notify() => onChanged?.call();

  /// The finger moved to [t]. The request waits for the drag to settle, and an older answer never wins.
  void scrubTo(double t) {
    _time = t;
    _notify();
    _pending?.cancel();
    final frame = cache.get(StillCache.keyFor(cfg, t));
    if (frame != null) {
      _frame = frame;
      _error = null;
      _loading = false;
      _notify();
      return;
    }
    _pending = Timer(debounce, () => _fetch(t));
  }

  /// Ask now, without waiting for the debounce: the end of a drag, or a screen opening.
  Future<void> loadNow(double t) async {
    _pending?.cancel();
    _time = t;
    await _fetch(t);
  }

  Future<void> _fetch(double t) async {
    final key = StillCache.keyFor(cfg, t);
    final cached = cache.get(key);
    if (cached != null) {
      _frame = cached;
      _error = null;
      _loading = false;
      _notify();
      return;
    }
    final mine = ++_token;
    _loading = true;
    _error = null;
    _notify();
    try {
      // The block body matters: `whenComplete` waits for anything its callback returns, and a one-liner would return the
      // very future it is completing - a deadlock, not a cleanup.
      final pending = _inFlight[key] ??= api.still(cfg, t).whenComplete(() {
        _inFlight.remove(key);
      });
      requests += 1;
      final frame = await pending;
      cache.put(key, frame);
      if (mine != _token) return; // a newer scrub is already on its way: this answer is stale
      _frame = frame;
      _loading = false;
      _notify();
    } catch (error) {
      if (mine != _token) return;
      _loading = false;
      _error = error is ApiException ? error.message : '$error';
      _notify();
    }
  }

  void dispose() {
    _pending?.cancel();
    _pending = null;
    onChanged = null;
  }
}
