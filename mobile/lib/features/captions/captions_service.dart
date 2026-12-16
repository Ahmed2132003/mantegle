// Captions: the cues the server stores, the transcription job, and the polling that follows it.
//
// The transcription runs on the server as a job (Whisper is far too heavy for the phone). The app queues it, follows it,
// and when it finishes pulls the cues and stores them on the project, so the editor always shows what the server holds.
import 'dart:convert';

import '../../core/api.dart';

/// One subtitle line: when it starts, when it ends, what it says.
class CaptionCue {
  const CaptionCue({required this.start, required this.end, required this.text});

  factory CaptionCue.fromJson(Map<String, dynamic> json) => CaptionCue(
        start: (json['start'] as num?)?.toDouble() ?? 0,
        end: (json['end'] as num?)?.toDouble() ?? 0,
        text: json['text'] as String? ?? '',
      );

  final double start;
  final double end;
  final String text;

  Map<String, dynamic> toJson() => {'start': start, 'end': end, 'text': text};

  CaptionCue copyWith({double? start, double? end, String? text}) =>
      CaptionCue(start: start ?? this.start, end: end ?? this.end, text: text ?? this.text);

  bool get isValid => end >= start && text.trim().isNotEmpty;

  @override
  bool operator ==(Object other) =>
      other is CaptionCue && other.start == start && other.end == end && other.text == text;

  @override
  int get hashCode => Object.hash(start, end, text);

  @override
  String toString() => 'CaptionCue($start-$end: $text)';
}

/// The states a caption job passes through, as the app shows them.
enum JobPhase { queued, running, done, failed, canceled }

/// A snapshot of one job.
class JobState {
  const JobState({
    required this.id,
    required this.phase,
    this.progress = 0,
    this.message = '',
    this.error = '',
  });

  factory JobState.fromJson(Map<String, dynamic> json) => JobState(
        id: json['id'] as String? ?? '',
        phase: switch (json['status'] as String? ?? '') {
          'queued' => JobPhase.queued,
          'running' => JobPhase.running,
          'done' => JobPhase.done,
          'canceled' => JobPhase.canceled,
          'failed' => JobPhase.failed,
          _ => JobPhase.queued,
        },
        progress: (json['progress'] as num?)?.toDouble() ?? 0,
        message: json['message'] as String? ?? '',
        error: json['error'] as String? ?? '',
      );

  final String id;
  final JobPhase phase;
  final double progress;
  final String message;
  final String error;

  bool get finished => phase == JobPhase.done || phase == JobPhase.failed || phase == JobPhase.canceled;
}

/// The captions calls the app makes. An interface, so the polling is tested without a server.
abstract class CaptionsApi {
  Future<List<CaptionCue>> load();

  /// Store the edited cues; returns what the server kept.
  Future<List<CaptionCue>> save(List<CaptionCue> cues, {String language = ''});

  /// Queue a transcription of [assetId]; returns the job id.
  Future<String> startTranscription(String assetId);

  /// One look at a job.
  Future<JobState> job(String jobId);

  /// When the job is done: download its cues and store them on the project.
  Future<List<CaptionCue>> applyTranscription(String jobId);
}

/// The real one, over the app's [ApiClient] and one project.
class HttpCaptionsApi implements CaptionsApi {
  HttpCaptionsApi(this.client, this.projectId);

  final ApiClient client;
  final String projectId;

  @override
  Future<List<CaptionCue>> load() async {
    final body = await client.getJson('/api/projects/$projectId/captions/');
    return _cues(body['cues']);
  }

  @override
  Future<List<CaptionCue>> save(List<CaptionCue> cues, {String language = ''}) async {
    final body = await client.putJson('/api/projects/$projectId/captions/', {
      'cues': [for (final cue in cues) cue.toJson()],
      'language': language,
    });
    return _cues(body['cues']);
  }

  @override
  Future<String> startTranscription(String assetId) async {
    final body = await client.postJson('/api/projects/$projectId/captions/transcribe/', {'asset': assetId});
    return body['job'] as String;
  }

  @override
  Future<JobState> job(String jobId) async => JobState.fromJson(await client.getJson('/api/jobs/$jobId/'));

  @override
  Future<List<CaptionCue>> applyTranscription(String jobId) async {
    final bytes = await client.getBytes('/api/jobs/$jobId/download/');
    final body = jsonDecode(utf8.decode(bytes));
    final cues = _cues(body is Map ? body['cues'] : null);
    final language = body is Map ? (body['language'] as String? ?? '') : '';
    return save(cues, language: language);
  }

  static List<CaptionCue> _cues(Object? raw) => (raw is List ? raw : const [])
      .whereType<Map<String, dynamic>>()
      .map(CaptionCue.fromJson)
      .toList(growable: false);
}

/// Follows one caption job until it finishes.
///
/// Polling stops on its own when the job finishes, when [stop] is called, or after [maxPolls] looks, so a job that never
/// answers cannot leave a timer running behind the screen.
class CaptionJobPoller {
  CaptionJobPoller({
    required this.api,
    required this.jobId,
    this.interval = const Duration(milliseconds: 800),
    this.maxPolls = 900,
  });

  final CaptionsApi api;
  final String jobId;
  final Duration interval;
  final int maxPolls;

  JobState? _state;
  List<CaptionCue>? _cues;
  String? _error;
  bool _running = false;
  int polls = 0;

  void Function()? onChanged;

  JobState? get state => _state;
  List<CaptionCue>? get cues => _cues;
  String? get error => _error;
  bool get running => _running;

  void _notify() => onChanged?.call();

  /// Start following. Returns when the job finished, failed, or polling stopped.
  Future<void> start() async {
    _running = true;
    _error = null;
    try {
      while (_running && polls < maxPolls) {
        polls += 1;
        JobState snapshot;
        try {
          snapshot = await api.job(jobId);
        } catch (error) {
          // One failed look is not a failed job: the next tick tries again.
          _error = error is ApiException ? error.message : '$error';
          _notify();
          await Future<void>.delayed(interval);
          continue;
        }
        _state = snapshot;
        _error = null;
        _notify();
        if (snapshot.phase == JobPhase.done) {
          try {
            _cues = await api.applyTranscription(jobId);
          } catch (error) {
            _error = error is ApiException ? error.message : '$error';
          }
          break;
        }
        if (snapshot.phase == JobPhase.failed || snapshot.phase == JobPhase.canceled) break;
        await Future<void>.delayed(interval);
      }
    } finally {
      _running = false;
      _notify();
    }
  }

  void stop() {
    _running = false;
  }
}
