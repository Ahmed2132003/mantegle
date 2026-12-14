// Submitting a render, following it, cancelling it, and trying again.
//
// The heavy work happens on the server; the phone's job is to hand over a cfg, keep the user informed while it runs, and
// never leave a job running that they asked to stop. [JobState] is shared with the caption poller: a job is a job.
import '../../core/api.dart';
import '../captions/captions_service.dart' show JobPhase, JobState;

/// The render calls the app makes. An interface, so the state machine is tested without a server.
abstract class RenderApi {
  /// Submit a render; [clientKey] makes a retry the same job instead of a second one.
  Future<JobState> submit(String projectId, Map<String, dynamic> cfg, {required String clientKey});

  Future<JobState> job(String jobId);

  Future<void> cancel(String jobId);

  /// The result file, once the job is done.
  Future<List<int>> download(String jobId);
}

/// The real one, over the app's [ApiClient].
class HttpRenderApi implements RenderApi {
  HttpRenderApi(this.client);

  final ApiClient client;

  @override
  Future<JobState> submit(String projectId, Map<String, dynamic> cfg, {required String clientKey}) async =>
      JobState.fromJson(await client.postJson('/api/projects/$projectId/jobs/',
          {'kind': 'render', 'cfg': cfg, 'client_key': clientKey}));

  @override
  Future<JobState> job(String jobId) async => JobState.fromJson(await client.getJson('/api/jobs/$jobId/'));

  @override
  Future<void> cancel(String jobId) async {
    await client.postJson('/api/jobs/$jobId/cancel/', const {});
  }

  @override
  Future<List<int>> download(String jobId) => client.getBytes('/api/jobs/$jobId/download/');
}

/// Watches one render from submit to the end, with cancel and retry.
class RenderService {
  RenderService({
    required this.api,
    required this.projectId,
    this.interval = const Duration(milliseconds: 800),
    this.maxPolls = 1800,
  });

  final RenderApi api;
  final String projectId;
  final Duration interval;
  final int maxPolls;

  JobState? _state;
  String? _error;
  String? _jobId;
  bool _running = false;
  int polls = 0;

  void Function()? onChanged;

  JobState? get state => _state;
  String? get error => _error;
  String? get jobId => _jobId;
  bool get running => _running;

  void _notify() => onChanged?.call();

  /// Submit [cfg] and follow it. [clientKey] must be stable for one attempt, so a retry after a lost answer is the same job.
  Future<JobState?> render(Map<String, dynamic> cfg, {required String clientKey}) async {
    _running = true;
    _error = null;
    _notify();
    try {
      final submitted = await api.submit(projectId, cfg, clientKey: clientKey);
      _jobId = submitted.id;
      _state = submitted;
      _notify();
      return await follow(submitted.id);
    } catch (error) {
      _error = error is ApiException ? error.message : '$error';
      _running = false;
      _notify();
      return null;
    }
  }

  /// Follow a job that already exists (a queued one, or one from the history list).
  Future<JobState?> follow(String jobId) async {
    _jobId = jobId;
    _running = true;
    polls = 0;
    _error = null;
    try {
      while (_running && polls < maxPolls) {
        polls += 1;
        JobState snapshot;
        try {
          snapshot = await api.job(jobId);
        } catch (error) {
          _error = error is ApiException ? error.message : '$error';
          _notify();
          await Future<void>.delayed(interval);
          continue;
        }
        _state = snapshot;
        _error = null;
        _notify();
        if (snapshot.finished) break;
        await Future<void>.delayed(interval);
      }
    } finally {
      _running = false;
      _notify();
    }
    return _state;
  }

  /// Ask the server to stop the job. The server decides: a running job stops at its next checkpoint.
  Future<void> cancel() async {
    final jobId = _jobId;
    if (jobId == null) return;
    try {
      await api.cancel(jobId);
      _state = JobState(id: jobId, phase: JobPhase.canceled, progress: _state?.progress ?? 0);
      _notify();
    } catch (error) {
      _error = error is ApiException ? error.message : '$error';
      _notify();
    }
  }

  void stop() {
    _running = false;
  }

  /// The bytes of a finished render.
  Future<List<int>?> download() async {
    final jobId = _jobId;
    if (jobId == null) return null;
    try {
      return await api.download(jobId);
    } catch (error) {
      _error = error is ApiException ? error.message : '$error';
      _notify();
      return null;
    }
  }
}
