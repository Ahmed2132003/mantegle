// Following a render: progress, cancel, retry, download.
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/captions/captions_service.dart' show JobPhase, JobState;
import 'package:mantegle_mobile/features/render/render_service.dart';

class FakeRenderApi implements RenderApi {
  FakeRenderApi({this.phases = const [JobPhase.queued, JobPhase.running, JobPhase.done], this.failSubmit = 0});

  final List<JobPhase> phases;
  int failSubmit;
  final List<String> submittedKeys = [];
  final List<String> canceled = [];
  int polls = 0;

  @override
  Future<JobState> submit(String projectId, Map<String, dynamic> cfg, {required String clientKey}) async {
    if (failSubmit > 0) {
      failSubmit -= 1;
      throw ApiException(null, 'Cannot reach the server at http://10.0.2.2:8000.');
    }
    submittedKeys.add(clientKey);
    return const JobState(id: 'job-1', phase: JobPhase.queued);
  }

  @override
  Future<JobState> job(String jobId) async {
    final phase = phases[polls.clamp(0, phases.length - 1)];
    polls += 1;
    return JobState(id: jobId, phase: phase, progress: phase == JobPhase.running ? 0.5 : 0);
  }

  @override
  Future<void> cancel(String jobId) async => canceled.add(jobId);

  @override
  Future<List<int>> download(String jobId) async => const [9, 9, 9];
}

void main() {
  final cfg = {'template': 3};

  test('a render is submitted and followed to done', () async {
    final api = FakeRenderApi();
    final service = RenderService(api: api, projectId: 'p', interval: const Duration(milliseconds: 5));
    final phases = <JobPhase>[];
    service.onChanged = () {
      final state = service.state;
      if (state != null) phases.add(state.phase);
    };
    final finalState = await service.render(cfg, clientKey: 'key-1');
    expect(finalState!.phase, JobPhase.done);
    expect(phases.take(3).toList(), [JobPhase.queued, JobPhase.queued, JobPhase.running]);
    expect(service.running, isFalse);
    expect(api.submittedKeys, ['key-1']);
  });

  test('a submit that cannot reach the server reports why and does not pretend to have a job', () async {
    final api = FakeRenderApi(failSubmit: 1);
    final service = RenderService(api: api, projectId: 'p', interval: Duration.zero);
    final result = await service.render(cfg, clientKey: 'key-1');
    expect(result, isNull);
    expect(service.error, contains('Cannot reach the server'));
    expect(service.jobId, isNull);
  });

  test('a retry uses the same client key, so the server sees one job', () async {
    final api = FakeRenderApi(failSubmit: 1);
    final service = RenderService(api: api, projectId: 'p', interval: Duration.zero);
    await service.render(cfg, clientKey: 'key-1');
    final second = await service.render(cfg, clientKey: 'key-1');
    expect(second!.phase, JobPhase.done);
    expect(api.submittedKeys, ['key-1']);
  });

  test('cancel asks the server and shows the job as canceled', () async {
    final api = FakeRenderApi(phases: const [JobPhase.running]);
    final service = RenderService(api: api, projectId: 'p', interval: const Duration(milliseconds: 20));
    final running = service.follow('job-1');
    await Future<void>.delayed(const Duration(milliseconds: 5));
    await service.cancel();
    expect(api.canceled, ['job-1']);
    expect(service.state!.phase, JobPhase.canceled);
    service.stop();
    await running;
  });

  test('a finished render downloads its bytes', () async {
    final service = RenderService(api: FakeRenderApi(), projectId: 'p', interval: Duration.zero);
    await service.render(cfg, clientKey: 'key-1');
    expect(await service.download(), [9, 9, 9]);
  });

  test('a failed job stops the following', () async {
    final api = FakeRenderApi(phases: const [JobPhase.running, JobPhase.failed]);
    final service = RenderService(api: api, projectId: 'p', interval: const Duration(milliseconds: 5));
    final state = await service.render(cfg, clientKey: 'key-1');
    expect(state!.phase, JobPhase.failed);
    expect(service.running, isFalse);
  });
}
