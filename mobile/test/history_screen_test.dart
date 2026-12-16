// The history screen: what ran, cancelling what is running, and running a failed job again from its own cfg.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/captions/captions_service.dart' show JobPhase, JobState;
import 'package:mantegle_mobile/features/history/history_screen.dart';
import 'package:mantegle_mobile/features/history/history_service.dart';
import 'package:mantegle_mobile/features/render/render_service.dart';

class FakeHistoryApi implements HistoryApi {
  FakeHistoryApi({this.jobs = const [], this.failList = false});

  List<JobState> jobs;
  final bool failList;
  final List<String> canceled = [];
  final List<String> askedCfg = [];

  @override
  Future<List<JobState>> list() async {
    if (failList) throw ApiException(500, 'the server fell over');
    return jobs;
  }

  @override
  Future<Map<String, dynamic>> cfg(String jobId) async {
    askedCfg.add(jobId);
    return {'template': 3, 'canvas': [1080, 1920]};
  }

  @override
  Future<void> cancel(String jobId) async => canceled.add(jobId);
}

class FakeRenderApi implements RenderApi {
  final List<String> submittedKeys = [];
  final List<Map<String, dynamic>> submittedCfgs = [];

  @override
  Future<JobState> submit(String projectId, Map<String, dynamic> cfg, {required String clientKey}) async {
    submittedKeys.add(clientKey);
    submittedCfgs.add(cfg);
    return const JobState(id: 'new-job', phase: JobPhase.queued);
  }

  @override
  Future<JobState> job(String jobId) async => JobState(id: jobId, phase: JobPhase.queued);

  @override
  Future<void> cancel(String jobId) async {}

  @override
  Future<List<int>> download(String jobId) async => const [];
}

JobState job(String id, JobPhase phase, {double progress = 0, String error = ''}) =>
    JobState(id: id, phase: phase, progress: progress, error: error);

Future<void> pumpHistory(WidgetTester tester, HistoryApi history, RenderApi render) async {
  await tester.pumpWidget(MaterialApp(
    home: HistoryScreen(history: history, render: render, projectId: 'p'),
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('every job is listed with its state', (tester) async {
    final history = FakeHistoryApi(jobs: [
      job('job-aaaaaaaa', JobPhase.done),
      job('job-bbbbbbbb', JobPhase.running, progress: 0.4),
      job('job-cccccccc', JobPhase.failed, error: 'the engine refused'),
    ]);
    await pumpHistory(tester, history, FakeRenderApi());
    expect(find.textContaining('done'), findsOneWidget);
    expect(find.textContaining('running'), findsOneWidget);
    expect(find.textContaining('failed'), findsOneWidget);
    expect(find.text('the engine refused'), findsOneWidget);
  });

  testWidgets('a running job can be cancelled, and then reads as cancelled', (tester) async {
    final history = FakeHistoryApi(jobs: [job('job-bbbbbbbb', JobPhase.running, progress: 0.4)]);
    await pumpHistory(tester, history, FakeRenderApi());
    await tester.tap(find.byKey(const ValueKey('history-cancel-job-bbbbbbbb')));
    await tester.pumpAndSettle();
    expect(history.canceled, ['job-bbbbbbbb']);
    expect(find.textContaining('canceled'), findsOneWidget);
  });

  testWidgets('a failed job is run again from its own cfg, with a new client key', (tester) async {
    final history = FakeHistoryApi(jobs: [job('job-cccccccc', JobPhase.failed)]);
    final render = FakeRenderApi();
    await pumpHistory(tester, history, render);
    await tester.tap(find.byKey(const ValueKey('history-retry-job-cccccccc')));
    await tester.pumpAndSettle();
    expect(history.askedCfg, ['job-cccccccc']);
    expect(render.submittedCfgs.single['template'], 3);
    expect(render.submittedKeys.single, startsWith('job-cccccccc-retry-'));
    expect(find.textContaining('new-job'), findsOneWidget, reason: 'the new run appears at the top of the list');
  });

  testWidgets('a queued job offers cancel but not run-again', (tester) async {
    await pumpHistory(tester, FakeHistoryApi(jobs: [job('job-dddddddd', JobPhase.queued)]), FakeRenderApi());
    expect(find.byKey(const ValueKey('history-cancel-job-dddddddd')), findsOneWidget);
    expect(find.byKey(const ValueKey('history-retry-job-dddddddd')), findsNothing);
  });

  testWidgets('an empty history says so', (tester) async {
    await pumpHistory(tester, FakeHistoryApi(), FakeRenderApi());
    expect(find.text('Nothing has run yet.'), findsOneWidget);
  });

  testWidgets('a load failure is shown, not swallowed', (tester) async {
    await pumpHistory(tester, FakeHistoryApi(failList: true), FakeRenderApi());
    expect(find.textContaining('the server fell over'), findsOneWidget);
  });
}
