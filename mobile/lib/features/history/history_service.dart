// The history: every job this account has run, and enough about each one to cancel it or run it again.
import '../../core/api.dart';
import '../captions/captions_service.dart' show JobPhase, JobState;
import '../render/render_service.dart';

/// The history calls the app makes. An interface, so the screen is tested without a server.
abstract class HistoryApi {
  /// Newest first, as the server orders them.
  Future<List<JobState>> list();

  /// The cfg a job was submitted with, so it can be submitted again unchanged.
  Future<Map<String, dynamic>> cfg(String jobId);

  Future<void> cancel(String jobId);
}

/// The real one, over the app's [ApiClient].
class HttpHistoryApi implements HistoryApi {
  HttpHistoryApi(this.client);

  final ApiClient client;

  @override
  Future<List<JobState>> list() async {
    final rows = await client.getJsonList('/api/jobs/');
    return [for (final row in rows) JobState.fromJson(row)];
  }

  @override
  Future<Map<String, dynamic>> cfg(String jobId) async {
    final body = await client.getJson('/api/jobs/$jobId/');
    final cfg = body['cfg'];
    return cfg is Map ? cfg.cast<String, dynamic>() : <String, dynamic>{};
  }

  @override
  Future<void> cancel(String jobId) async {
    await client.postJson('/api/jobs/$jobId/cancel/', const {});
  }
}

/// A job as the history shows it: the server's state, plus whether it is mid-action.
class HistoryEntry {
  const HistoryEntry({required this.job, this.busy = false});

  final JobState job;
  final bool busy;

  String get id => job.id;
  bool get canCancel => job.phase == JobPhase.queued || job.phase == JobPhase.running;
  bool get canRetry =>
      job.phase == JobPhase.done || job.phase == JobPhase.failed || job.phase == JobPhase.canceled;

  HistoryEntry copyWith({JobState? job, bool? busy}) =>
      HistoryEntry(job: job ?? this.job, busy: busy ?? this.busy);
}

/// Runs a job again from its history entry, with a fresh client key so the server treats it as a new run.
class HistoryActions {
  const HistoryActions({required this.history, required this.render});

  final HistoryApi history;
  final RenderApi render;

  Future<JobState?> retry(HistoryEntry entry, String projectId) async {
    final cfg = await history.cfg(entry.id);
    final key = '${entry.id}-retry-${DateTime.now().microsecondsSinceEpoch}';
    return render.submit(projectId, cfg, clientKey: key);
  }
}
