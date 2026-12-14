// The caption job state machine: follow it, retry a failed look, stop when told, apply the cues when it is done.
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/captions/captions_service.dart';

CaptionCue cue(double start, String text) => CaptionCue(start: start, end: start + 1, text: text);

/// A captions API that answers job polls from a script, and records what the app did.
class FakeCaptionsApi implements CaptionsApi {
  FakeCaptionsApi(this.script, {this.pollsFailFirst = 0, this.applyFails = false});

  final List<JobState> script;
  int pollsFailFirst;
  final bool applyFails;
  final List<String> calls = [];
  int pollIndex = 0;
  List<CaptionCue> saved = const [];

  @override
  Future<List<CaptionCue>> load() async {
    calls.add('load');
    return [cue(0, 'first')];
  }

  @override
  Future<List<CaptionCue>> save(List<CaptionCue> cues, {String language = ''}) async {
    calls.add('save');
    saved = cues;
    return cues;
  }

  @override
  Future<String> startTranscription(String assetId) async {
    calls.add('transcribe:$assetId');
    return 'job-1';
  }

  @override
  Future<JobState> job(String jobId) async {
    if (pollsFailFirst > 0) {
      pollsFailFirst -= 1;
      throw ApiException(null, 'Cannot reach the server');
    }
    final state = script[pollIndex.clamp(0, script.length - 1)];
    pollIndex += 1;
    return state;
  }

  @override
  Future<List<CaptionCue>> applyTranscription(String jobId) async {
    calls.add('apply');
    if (applyFails) throw ApiException(400, 'the cues were refused');
    return save([cue(0, 'from the engine')], language: 'ar');
  }
}

JobState jobState(String status, {double progress = 0, String error = ''}) => JobState(
      id: 'job-1',
      phase: switch (status) {
        'queued' => JobPhase.queued,
        'running' => JobPhase.running,
        'done' => JobPhase.done,
        'failed' => JobPhase.failed,
        _ => JobPhase.canceled,
      },
      progress: progress,
      error: error,
    );

void main() {
  test('a job is followed from queued to done, and its cues are stored', () async {
    final api = FakeCaptionsApi([jobState('queued'), jobState('running', progress: 0.5), jobState('done')]);
    final poller = CaptionJobPoller(api: api, jobId: 'job-1', interval: const Duration(milliseconds: 5));
    final seen = <JobPhase>[];
    poller.onChanged = () {
      final state = poller.state;
      if (state != null) seen.add(state.phase);
    };
    await poller.start();
    expect(seen.take(3).toList(), [JobPhase.queued, JobPhase.running, JobPhase.done]);
    expect(seen.last, JobPhase.done, reason: 'the final notify repeats the last state, it does not invent one');
    expect(poller.cues, [cue(0, 'from the engine')]);
    expect(api.calls, containsAllInOrder(['apply', 'save']));
    expect(poller.running, isFalse);
  });

  test('a failed job stops the polling and keeps the error', () async {
    final api = FakeCaptionsApi([jobState('running'), jobState('failed', error: 'AI_NOT_INSTALLED')]);
    final poller = CaptionJobPoller(api: api, jobId: 'job-1', interval: const Duration(milliseconds: 5));
    await poller.start();
    expect(poller.state!.phase, JobPhase.failed);
    expect(poller.state!.error, 'AI_NOT_INSTALLED');
    expect(poller.cues, isNull);
    expect(api.calls, isNot(contains('apply')));
    expect(poller.polls, 2);
  });

  test('a look that fails is retried, not treated as a failed job', () async {
    final api = FakeCaptionsApi([jobState('done')], pollsFailFirst: 2);
    final poller = CaptionJobPoller(api: api, jobId: 'job-1', interval: const Duration(milliseconds: 5));
    await poller.start();
    expect(poller.state!.phase, JobPhase.done);
    expect(poller.cues, isNotNull);
    expect(poller.polls, 3);
  });

  test('stop() ends the polling before the job finishes', () async {
    final api = FakeCaptionsApi([jobState('running')]);
    final poller = CaptionJobPoller(api: api, jobId: 'job-1', interval: const Duration(milliseconds: 20));
    final running = poller.start();
    await Future<void>.delayed(const Duration(milliseconds: 5));
    poller.stop();
    await running;
    expect(poller.running, isFalse);
    expect(poller.polls, lessThan(5));
    expect(poller.state!.phase, JobPhase.running);
  });

  test('maxPolls stops a job that never answers', () async {
    final api = FakeCaptionsApi([jobState('running')]);
    final poller = CaptionJobPoller(api: api, jobId: 'job-1', interval: Duration.zero, maxPolls: 3);
    await poller.start();
    expect(poller.polls, 3);
    expect(poller.running, isFalse);
  });

  test('cues that the server refuses surface as an error, not as cues', () async {
    final api = FakeCaptionsApi([jobState('done')], applyFails: true);
    final poller = CaptionJobPoller(api: api, jobId: 'job-1', interval: Duration.zero);
    await poller.start();
    expect(poller.cues, isNull);
    expect(poller.error, 'the cues were refused');
  });

  test('a cue knows when it is not usable', () {
    expect(const CaptionCue(start: 0, end: 1, text: 'ok').isValid, isTrue);
    expect(const CaptionCue(start: 2, end: 1, text: 'backwards').isValid, isFalse);
    expect(const CaptionCue(start: 0, end: 1, text: '   ').isValid, isFalse);
  });
}
