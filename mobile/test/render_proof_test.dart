// The render submit path against a real server: one job for a retried key, the cfg coming back with the detail,
// and the queue draining a submit that failed while the server was unreachable.
//
//   P50A_BASE=http://127.0.0.1:8773 P50A_TOKEN=... P50A_PROJECT=... flutter test test/render_proof_test.dart
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/captions/captions_service.dart' show JobPhase, JobState;
import 'package:mantegle_mobile/features/render/render_queue.dart';
import 'package:mantegle_mobile/features/render/render_service.dart';

void main() {
  final base = Platform.environment['P50A_BASE'] ?? '';
  final token = Platform.environment['P50A_TOKEN'] ?? '';
  final project = Platform.environment['P50A_PROJECT'] ?? '';
  final skip = [base, token, project].any((value) => value.isEmpty) ? 'set P50A_BASE/TOKEN/PROJECT' : null;

  ApiClient client() => ApiClient(
        dio: Dio(BaseOptions(baseUrl: base, connectTimeout: const Duration(seconds: 10))),
      )..token = token;

  final cfg = {
    'template': 1,
    'canvas': [1080, 1920],
    't1': {
      'background': {'type': 'color', 'value': '#101820'},
    },
  };

  test('the same client key twice is one job on the real server', () async {
    final api = HttpRenderApi(client());
    final first = await api.submit(project, cfg, clientKey: 'proof-key-1');
    final second = await api.submit(project, cfg, clientKey: 'proof-key-1');
    // ignore: avoid_print
    print('first ${first.id} ${first.phase.name}, second ${second.id} ${second.phase.name}');
    expect(second.id, first.id);
  }, skip: skip);

  test('the job detail carries the cfg a retry needs', () async {
    final api = HttpRenderApi(client());
    final job = await api.submit(project, cfg, clientKey: 'proof-key-2');
    final detail = await client().getJson('/api/jobs/${job.id}/');
    // ignore: avoid_print
    print('cfg back: ${detail['cfg']}');
    expect(detail['cfg'], isA<Map<String, dynamic>>());
    expect((detail['cfg'] as Map)['template'], 1);
  }, skip: skip);

  test('a queue drained offline submits once and keeps the job id', () async {
    final store = InMemoryQueueStore();
    final queue = RenderQueue(store: store, api: _OfflineRenderApi());
    await queue.enqueue(clientKey: 'proof-key-3', projectId: project, cfg: cfg);
    final failed = await queue.drain();
    // ignore: avoid_print
    print('drain while offline: $failed');
    expect(failed.failed, 1);

    final online = RenderQueue(store: store, api: HttpRenderApi(client()));
    final report = await online.drain();
    // ignore: avoid_print
    print('drain once reachable: $report');
    expect(report.submitted, 1);
    final item = (await online.items()).single;
    expect(item.jobId, isNotNull);
    expect(item.state, isIn([JobPhase.queued, JobPhase.running, JobPhase.done]));
  }, skip: skip);
}

class _OfflineRenderApi implements RenderApi {
  @override
  Future<JobState> submit(String projectId, Map<String, dynamic> cfg, {required String clientKey}) async =>
      throw ApiException(null, 'Cannot reach the server');

  @override
  Future<JobState> job(String jobId) async => throw ApiException(null, 'Cannot reach the server');

  @override
  Future<void> cancel(String jobId) async {}

  @override
  Future<List<int>> download(String jobId) async => const [];
}
