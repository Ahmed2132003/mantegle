// The scrub logic: one request per settled position, a bounded cache, and no stale frame winning.
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/preview/preview_service.dart';

Uint8List frameOf(int value) => Uint8List.fromList([value, value, value]);

/// A preview API that answers after a delay the test chooses per time, and records what was asked.
class FakePreviewApi implements PreviewApi {
  FakePreviewApi({this.delayFor = const {}, this.defaultDelay = Duration.zero});

  final Map<double, Duration> delayFor;
  final Duration defaultDelay;
  final List<double> asked = [];

  @override
  Future<Uint8List> still(Map<String, dynamic> cfg, double t) async {
    asked.add(t);
    await Future<void>.delayed(delayFor[t] ?? defaultDelay);
    return frameOf(t.round());
  }

  @override
  Future<String> proxy(String assetId) async => '/api/projects/p/preview/proxy/$assetId.mp4';
}

/// A preview API that always fails, to check the message reaches the screen.
class FailingPreviewApi implements PreviewApi {
  @override
  Future<Uint8List> still(Map<String, dynamic> cfg, double t) async =>
      throw ApiException(502, 'the still could not be rendered');

  @override
  Future<String> proxy(String assetId) async => '';
}

void main() {
  final cfg = {'template': 3};

  test('a drag asks once, for where the finger stopped', () async {
    final api = FakePreviewApi();
    final controller = PreviewController(api: api, cfg: cfg, debounce: const Duration(milliseconds: 30));
    for (final t in [0.1, 0.2, 0.3, 0.4, 0.5]) {
      controller.scrubTo(t);
    }
    expect(api.asked, isEmpty, reason: 'nothing goes out while the finger is still moving');
    await Future<void>.delayed(const Duration(milliseconds: 80));
    expect(api.asked, [0.5]);
    expect(controller.requests, 1);
    expect(controller.frame, frameOf(1));
    controller.dispose();
  });

  test('the same position twice is served from the cache', () async {
    final api = FakePreviewApi();
    final controller = PreviewController(api: api, cfg: cfg, debounce: Duration.zero);
    await controller.loadNow(1.0);
    await controller.loadNow(1.0);
    expect(api.asked, [1.0]);
    expect(controller.frame, frameOf(1));
    expect(controller.cache.size, 1);
    controller.dispose();
  });

  test('times inside the same quarter second share one still', () async {
    expect(StillCache.keyFor(cfg, 1.01), StillCache.keyFor(cfg, 1.10));
    expect(StillCache.keyFor(cfg, 1.01), isNot(StillCache.keyFor(cfg, 1.30)));
    expect(StillCache.keyFor(cfg, 1.0), isNot(StillCache.keyFor({'template': 1}, 1.0)));
  });

  test('an older answer that arrives late does not replace a newer frame', () async {
    final api = FakePreviewApi(delayFor: {1.0: const Duration(milliseconds: 80)});
    final controller = PreviewController(api: api, cfg: cfg, debounce: Duration.zero);
    final older = controller.loadNow(1.0);
    await controller.loadNow(2.0);
    expect(controller.frame, frameOf(2));
    await older;
    expect(controller.frame, frameOf(2),
        reason: 'the frame must match the finger, not the order answers arrive in');
    controller.dispose();
  });

  test('the cache is bounded and drops the least recently used frame', () async {
    final cache = StillCache(limit: 2);
    cache.put('a', frameOf(1));
    cache.put('b', frameOf(2));
    expect(cache.get('a'), frameOf(1));
    cache.put('c', frameOf(3));
    expect(cache.size, 2);
    expect(cache.get('a'), frameOf(1));
    expect(cache.get('b'), isNull);
    expect(cache.get('c'), frameOf(3));
  });

  test('a refused still shows the server message and stops loading', () async {
    final controller = PreviewController(api: FailingPreviewApi(), cfg: cfg, debounce: Duration.zero);
    await controller.loadNow(3.0);
    expect(controller.loading, isFalse);
    expect(controller.error, 'the still could not be rendered');
    expect(controller.frame, isNull);
    controller.dispose();
  });
}
