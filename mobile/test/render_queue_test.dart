// The offline queue, including the three ways it is most likely to be wrong.
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/captions/captions_service.dart' show JobPhase, JobState;
import 'package:mantegle_mobile/features/render/render_queue.dart';
import 'package:mantegle_mobile/features/render/render_service.dart';

/// A render API the test scripts: whether the server is reachable, and what each job's state is.
class ScriptedRenderApi implements RenderApi {
  ScriptedRenderApi({this.offline = false, this.jobPhases = const {}});

  bool offline;
  Map<String, JobPhase> jobPhases;
  final List<String> submittedKeys = [];
  final List<String> askedJobs = [];

  @override
  Future<JobState> submit(String projectId, Map<String, dynamic> cfg, {required String clientKey}) async {
    if (offline) throw ApiException(null, 'Cannot reach the server at http://10.0.2.2:8000.');
    submittedKeys.add(clientKey);
    return JobState(id: 'job-${submittedKeys.length}', phase: JobPhase.queued);
  }

  @override
  Future<JobState> job(String jobId) async {
    if (offline) throw ApiException(null, 'Cannot reach the server');
    askedJobs.add(jobId);
    return JobState(id: jobId, phase: jobPhases[jobId] ?? JobPhase.running);
  }

  @override
  Future<void> cancel(String jobId) async {}

  @override
  Future<List<int>> download(String jobId) async => const [1, 2, 3];
}

void main() {
  final cfg = {'template': 3, 'canvas': [1080, 1920]};

  test('a render queued while offline survives a restart and is submitted once', () async {
    final api = ScriptedRenderApi(offline: true);
    final store = InMemoryQueueStore();
    final queue = RenderQueue(store: store, api: api);

    await queue.enqueue(clientKey: 'key-1', projectId: 'p', cfg: cfg);
    final first = await queue.drain();
    expect(first.failed, 1);
    expect((await queue.items()).single.jobId, isNull, reason: 'nothing was submitted, so there is no job id yet');

    // The app is killed here: a new queue over the same store is all that is left.
    api.offline = false;
    final restarted = RenderQueue(store: store, api: api);
    final report = await restarted.drain();
    expect(report.submitted, 1);
    expect(api.submittedKeys, ['key-1']);
    expect((await restarted.items()).single.jobId, 'job-1');
  });

  test('the same client key queued twice makes one job, not two', () async {
    final api = ScriptedRenderApi();
    final queue = RenderQueue(store: InMemoryQueueStore(), api: api);
    await queue.enqueue(clientKey: 'key-1', projectId: 'p', cfg: cfg);
    await queue.enqueue(clientKey: 'key-1', projectId: 'p', cfg: cfg);
    expect((await queue.items()).length, 1);
    await queue.drain();
    await queue.drain();
    expect(api.submittedKeys, ['key-1'], reason: 'a second drain must not resubmit a job that already has an id');
  });

  test('a job that finished while the phone was offline is taken from the server, not resubmitted', () async {
    final api = ScriptedRenderApi(jobPhases: {'job-9': JobPhase.done});
    final store = InMemoryQueueStore([
      const PendingRender(clientKey: 'key-9', projectId: 'p', cfg: {'template': 1}, jobId: 'job-9'),
    ]);
    final queue = RenderQueue(store: store, api: api);
    final report = await queue.drain();
    expect(report.finished, 1);
    expect(api.submittedKeys, isEmpty, reason: 'it already had a job id: asking is enough');
    expect(api.askedJobs, ['job-9']);
    expect(await queue.items(), isEmpty, reason: 'a finished job leaves the queue');
  });

  test('a job that is still running stays in the queue with the state the server reports', () async {
    final api = ScriptedRenderApi(jobPhases: {'job-9': JobPhase.running});
    final store = InMemoryQueueStore([
      const PendingRender(clientKey: 'key-9', projectId: 'p', cfg: {'template': 1}, jobId: 'job-9'),
    ]);
    final queue = RenderQueue(store: store, api: api);
    final report = await queue.drain();
    expect(report.kept, 1);
    final item = (await queue.items()).single;
    expect(item.jobId, 'job-9');
    expect(item.state, JobPhase.running);
  });

  test('a job whose look fails is kept, not resubmitted', () async {
    final api = ScriptedRenderApi(offline: true);
    final store = InMemoryQueueStore([
      const PendingRender(clientKey: 'key-9', projectId: 'p', cfg: {'template': 1}, jobId: 'job-9'),
    ]);
    final queue = RenderQueue(store: store, api: api);
    final report = await queue.drain();
    expect(report.kept, 1);
    expect(api.submittedKeys, isEmpty);
    expect((await queue.items()).single.jobId, 'job-9');
  });

  test('a failed submit keeps the item with the reason and counts the attempt', () async {
    final api = ScriptedRenderApi(offline: true);
    final queue = RenderQueue(store: InMemoryQueueStore(), api: api);
    await queue.enqueue(clientKey: 'key-1', projectId: 'p', cfg: cfg);
    await queue.drain();
    await queue.drain();
    final item = (await queue.items()).single;
    expect(item.attempts, 2);
    expect(item.lastError, contains('Cannot reach the server'));
    expect(item.jobId, isNull);
  });

  test('remove and clear empty the queue', () async {
    final queue = RenderQueue(store: InMemoryQueueStore(), api: ScriptedRenderApi(offline: true));
    await queue.enqueue(clientKey: 'a', projectId: 'p', cfg: cfg);
    await queue.enqueue(clientKey: 'b', projectId: 'p', cfg: cfg);
    await queue.remove('a');
    expect((await queue.items()).single.clientKey, 'b');
    await queue.clear();
    expect(await queue.items(), isEmpty);
  });

  test('the queue round-trips through its store unchanged', () async {
    final store = InMemoryQueueStore();
    final queue = RenderQueue(store: store, api: ScriptedRenderApi(offline: true));
    await queue.enqueue(clientKey: 'key-1', projectId: 'p', cfg: cfg);
    final reloaded = await store.load();
    expect(reloaded.single.clientKey, 'key-1');
    expect(reloaded.single.cfg['canvas'], [1080, 1920]);
    expect(PendingRender.fromJson(reloaded.single.toJson()).toJson(), reloaded.single.toJson());
  });
}
