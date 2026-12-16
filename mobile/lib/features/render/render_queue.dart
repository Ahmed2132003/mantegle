// The offline queue: a render the user asked for while the server was unreachable, kept until it lands.
//
// Three things have to survive being wrong, and each has a test:
//   1. the app is killed between queueing and submitting - the item is already on disk, and its client key makes the
//      retry the same job on the server, not a second one;
//   2. the same render is queued twice - the queue is keyed by the client key, so the second enqueue is a no-op;
//   3. the job's server-side state moved on while the phone was offline - a drained item asks the server about its job id
//      and takes the server's answer, instead of resubmitting or guessing.
import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import '../captions/captions_service.dart' show JobPhase, JobState;
import 'render_service.dart';

/// One render waiting to be submitted, or submitted and waiting to be seen through.
class PendingRender {
  const PendingRender({
    required this.clientKey,
    required this.projectId,
    required this.cfg,
    this.jobId,
    this.state = JobPhase.queued,
    this.attempts = 0,
    this.lastError = '',
  });

  factory PendingRender.fromJson(Map<String, dynamic> json) => PendingRender(
        clientKey: json['client_key'] as String,
        projectId: json['project_id'] as String,
        cfg: (json['cfg'] as Map?)?.cast<String, dynamic>() ?? const {},
        jobId: json['job_id'] as String?,
        state: JobPhase.values.firstWhere(
          (phase) => phase.name == (json['state'] as String? ?? ''),
          orElse: () => JobPhase.queued,
        ),
        attempts: (json['attempts'] as num?)?.toInt() ?? 0,
        lastError: json['last_error'] as String? ?? '',
      );

  final String clientKey;
  final String projectId;
  final Map<String, dynamic> cfg;
  final String? jobId;
  final JobPhase state;
  final int attempts;
  final String lastError;

  bool get submitted => jobId != null;

  PendingRender copyWith({String? jobId, JobPhase? state, int? attempts, String? lastError}) => PendingRender(
        clientKey: clientKey,
        projectId: projectId,
        cfg: cfg,
        jobId: jobId ?? this.jobId,
        state: state ?? this.state,
        attempts: attempts ?? this.attempts,
        lastError: lastError ?? this.lastError,
      );

  Map<String, dynamic> toJson() => {
        'client_key': clientKey,
        'project_id': projectId,
        'cfg': cfg,
        'job_id': jobId,
        'state': state.name,
        'attempts': attempts,
        'last_error': lastError,
      };
}

/// Where the queue lives between launches.
abstract class QueueStore {
  Future<List<PendingRender>> load();
  Future<void> save(List<PendingRender> items);
}

/// The real one: shared_preferences, one JSON string.
class PrefsQueueStore implements QueueStore {
  static const String _key = 'mantegle.render_queue';

  @override
  Future<List<PendingRender>> load() async {
    final raw = (await SharedPreferences.getInstance()).getString(_key);
    if (raw == null || raw.isEmpty) return const [];
    try {
      final decoded = jsonDecode(raw);
      return (decoded is List ? decoded : const [])
          .whereType<Map<String, dynamic>>()
          .map(PendingRender.fromJson)
          .toList(growable: false);
    } catch (_) {
      // A queue that cannot be read is a queue that would crash the app on every launch: drop it and move on.
      return const [];
    }
  }

  @override
  Future<void> save(List<PendingRender> items) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_key, jsonEncode([for (final item in items) item.toJson()]));
  }
}

/// A store that keeps the queue in memory: what the tests use, and a stand-in for a device with no preferences.
class InMemoryQueueStore implements QueueStore {
  InMemoryQueueStore([List<PendingRender> initial = const []]) : items = List<PendingRender>.of(initial);

  List<PendingRender> items;

  @override
  Future<List<PendingRender>> load() async => List<PendingRender>.of(items);

  @override
  Future<void> save(List<PendingRender> next) async => items = List<PendingRender>.of(next);
}

/// What draining the queue did, so the screen can say something true about it.
class DrainReport {
  const DrainReport({this.submitted = 0, this.finished = 0, this.kept = 0, this.failed = 0});

  final int submitted;
  final int finished;
  final int kept;
  final int failed;

  @override
  String toString() => 'submitted $submitted, finished $finished, kept $kept, failed $failed';
}

/// The queue itself.
class RenderQueue {
  RenderQueue({required this.store, required this.api});

  final QueueStore store;
  final RenderApi api;
  List<PendingRender> _items = const [];
  bool _loaded = false;

  Future<List<PendingRender>> items() async {
    if (!_loaded) {
      _items = await store.load();
      _loaded = true;
    }
    return List<PendingRender>.unmodifiable(_items);
  }

  Future<void> _persist(List<PendingRender> next) async {
    _items = List<PendingRender>.of(next);
    _loaded = true;
    await store.save(_items);
  }

  /// Put a render in the queue. Saved to disk *before* the network is touched, so a kill in between loses nothing.
  /// The same [clientKey] twice is a no-op.
  Future<PendingRender> enqueue({
    required String clientKey,
    required String projectId,
    required Map<String, dynamic> cfg,
  }) async {
    final current = await items();
    final existing = current.where((item) => item.clientKey == clientKey).firstOrNull;
    if (existing != null) return existing;
    final item = PendingRender(clientKey: clientKey, projectId: projectId, cfg: cfg);
    await _persist([...current, item]);
    return item;
  }

  /// Try to submit everything pending, and reconcile everything already submitted with the server.
  Future<DrainReport> drain() async {
    var submitted = 0, finished = 0, kept = 0, failed = 0;
    final current = await items();
    final next = <PendingRender>[];
    for (final item in current) {
      final jobId = item.jobId;
      if (jobId == null) {
        try {
          final job = await api.submit(item.projectId, item.cfg, clientKey: item.clientKey);
          submitted += 1;
          if (job.finished) {
            finished += 1;
          } else {
            next.add(item.copyWith(jobId: job.id, state: job.phase, attempts: item.attempts + 1));
          }
        } catch (error) {
          failed += 1;
          next.add(item.copyWith(
            attempts: item.attempts + 1,
            lastError: error.toString(),
            state: JobPhase.queued,
          ));
        }
        continue;
      }
      try {
        final job = await api.job(jobId);
        if (job.finished) {
          finished += 1;
        } else {
          kept += 1;
          next.add(item.copyWith(state: job.phase));
        }
      } catch (_) {
        // The server still cannot be reached: keep the item and its job id, nothing is resubmitted.
        kept += 1;
        next.add(item);
      }
    }
    await _persist(next);
    return DrainReport(submitted: submitted, finished: finished, kept: kept, failed: failed);
  }

  /// Forget one item (the user gave up on it, or it finished and was recorded elsewhere).
  Future<void> remove(String clientKey) async {
    final current = await items();
    await _persist(current.where((item) => item.clientKey != clientKey).toList(growable: false));
  }

  Future<void> clear() async => _persist(const []);

  /// The jobs the queue still cares about, for a screen that wants to show them alongside the history.
  Future<List<JobState>> pendingStates() async {
    final current = await items();
    return [
      for (final item in current)
        if (item.jobId != null) JobState(id: item.jobId!, phase: item.state),
    ];
  }
}
