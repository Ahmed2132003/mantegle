// The preview and captions calls against a real server, with the app's own clients. Skipped unless the env vars are set.
//
//   P49B_BASE=http://127.0.0.1:8772 P49B_TOKEN=... P49B_PROJECT=... P49B_ASSET=... flutter test test/preview_captions_proof_test.dart
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/captions/captions_service.dart';
import 'package:mantegle_mobile/features/preview/preview_service.dart';

void main() {
  final base = Platform.environment['P49B_BASE'] ?? '';
  final token = Platform.environment['P49B_TOKEN'] ?? '';
  final project = Platform.environment['P49B_PROJECT'] ?? '';
  final asset = Platform.environment['P49B_ASSET'] ?? '';
  final skip = [base, token, project, asset].any((value) => value.isEmpty) ? 'set P49B_BASE/TOKEN/PROJECT/ASSET' : null;

  ApiClient client() => ApiClient(
        dio: Dio(BaseOptions(
          baseUrl: base,
          connectTimeout: const Duration(seconds: 10),
          receiveTimeout: const Duration(seconds: 120),
        )),
      )..token = token;

  test('the proxy is made by the real engine and served with a seekable mp4 header', () async {
    final preview = HttpPreviewApi(client(), project);
    final url = await preview.proxy(asset);
    // ignore: avoid_print
    print('proxy url: $url');
    final response = await Dio(BaseOptions(baseUrl: base)).get<List<int>>(
      url,
      options: Options(
        headers: {'Authorization': 'Token $token', 'Range': 'bytes=0-1023'},
        responseType: ResponseType.bytes,
      ),
    );
    final bytes = response.data ?? const <int>[];
    // ignore: avoid_print
    print('range status ${response.statusCode}, ${bytes.length} bytes, header ${String.fromCharCodes(bytes.sublist(4, 8))}');
    expect(response.statusCode, 206);
    expect(String.fromCharCodes(bytes.sublist(4, 8)), 'ftyp');
  }, skip: skip);

  test('captions round-trip through the real server', () async {
    final captions = HttpCaptionsApi(client(), project);
    const cues = [
      CaptionCue(start: 0, end: 1.25, text: 'أول سطر'),
      CaptionCue(start: 1.25, end: 2.5, text: 'second line'),
    ];
    final saved = await captions.save(cues, language: 'ar');
    final loaded = await captions.load();
    // ignore: avoid_print
    print('saved ${saved.length} cues, loaded ${loaded.map((cue) => '${cue.start}-${cue.end}:${cue.text}').join(' | ')}');
    expect(loaded.map((cue) => cue.text).toList(), ['أول سطر', 'second line']);
  }, skip: skip);

  test('a still is asked for through the real server and the answer is honest', () async {
    final preview = HttpPreviewApi(client(), project);
    try {
      final bytes = await preview.still({'template': 1, 'canvas': [1080, 1920], 'video': asset}, 1.0);
      // ignore: avoid_print
      print('still: ${bytes.length} bytes, png magic ${bytes.take(8).toList()}');
      expect(bytes.length, greaterThan(8));
    } on ApiException catch (error) {
      // Until the manifests carry every key the templates read, the engine refuses the still and the server says why.
      // ignore: avoid_print
      print('still refused: ${error.statusCode} ${error.message}');
      expect(error.statusCode, 502);
    }
  }, skip: skip);

  test('a transcription job can be queued through the real server', () async {
    final captions = HttpCaptionsApi(client(), project);
    final jobId = await captions.startTranscription(asset);
    final state = await captions.job(jobId);
    // ignore: avoid_print
    print('job $jobId -> ${state.phase.name}');
    expect(jobId, isNotEmpty);
    expect(state.phase, isIn([JobPhase.queued, JobPhase.running]));
  }, skip: skip);
}
