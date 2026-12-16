// P48A proof, as a test so it runs on the Flutter test runner (the app's code imports Flutter, so plain `dart run` cannot
// load it): a real upload against a real server, interrupted on purpose and resumed.
//
// It is skipped unless the environment points it at a server:
//   P48A_BASE=http://127.0.0.1:8768 P48A_TOKEN=... P48A_PROJECT=... P48A_FILE=/tmp/clip.mp4 \
//     flutter test test/upload_proof_test.dart
//
// What it does: uploads the first two chunks, throws the session away (what a crash or a lost connection does), resumes the
// same asset from the offset the server reports, completes it, downloads it and compares the sha256.
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/upload/upload_service.dart';

void main() {
  final base = Platform.environment['P48A_BASE'] ?? '';
  final token = Platform.environment['P48A_TOKEN'] ?? '';
  final project = Platform.environment['P48A_PROJECT'] ?? '';
  final path = Platform.environment['P48A_FILE'] ?? '';
  final configured = base.isNotEmpty && token.isNotEmpty && project.isNotEmpty && path.isNotEmpty;

  test('a real upload survives an interruption and comes back byte for byte', () async {
    final file = File(path);
    final size = await file.length();
    final expected = await UploadService.sha256OfFile(path);
    // ignore: avoid_print
    print('file: $path ($size bytes) sha256 $expected');

    final dio = Dio(BaseOptions(
      baseUrl: base,
      connectTimeout: const Duration(seconds: 30),
      receiveTimeout: const Duration(seconds: 120),
    ));
    final api = ApiClient(dio: dio)..token = token;
    final assets = HttpAssetApi(api);
    final service = UploadService(assets, retryDelay: const Duration(milliseconds: 200));

    final session = await service.start(project, file);
    // ignore: avoid_print
    print('declared asset ${session.assetId}, chunk size ${session.chunkSize}');
    expect(session.chunkSize, greaterThan(0));

    // 1. two chunks, then walk away. One PUT per chunk: the server refuses anything larger than its chunk size.
    final handle = await file.open();
    AssetState afterTwo = await assets.state(session.assetId);
    for (var i = 0; i < 2 && afterTwo.received < size; i += 1) {
      await handle.setPosition(afterTwo.received);
      final bytes = await handle.read(session.chunkSize);
      afterTwo = await assets.putChunk(session.assetId, afterTwo.received, bytes);
    }
    await handle.close();
    // ignore: avoid_print
    print('interrupted after ${afterTwo.received} of ${afterTwo.size} bytes');
    expect(afterTwo.received, greaterThan(0));
    expect(afterTwo.received, lessThan(size), reason: 'the interruption must be mid-file, not after it');
    expect(afterTwo.ready, isFalse);

    // 2. a fresh service, as after an app restart: it asks the server where it got to.
    final resumed = await service.start(project, file, resumeAssetId: session.assetId);
    // ignore: avoid_print
    print('resuming at ${resumed.received} bytes');
    expect(resumed.received, afterTwo.received);

    final pushed = await service.push(resumed, file);
    // ignore: avoid_print
    print('pushed ${pushed.received} of ${pushed.size} bytes');
    expect(pushed.received, size);

    final state = await service.complete(pushed);
    // ignore: avoid_print
    print('status: ${state.status}');
    expect(state.ready, isTrue);

    // 3. back down again, and compared.
    final response = await dio.get<List<int>>(
      '/api/assets/${state.id}/download/',
      options: Options(responseType: ResponseType.bytes, headers: {'Authorization': 'Token $token'}),
    );
    final back = response.data ?? const <int>[];
    // ignore: avoid_print
    print('downloaded ${back.length} bytes, sha256 ${UploadService.sha256Bytes(back)}');
    expect(back.length, size);
    expect(UploadService.sha256Bytes(back), expected);
  }, timeout: const Timeout(Duration(minutes: 5)), skip: configured ? false : 'set P48A_BASE/TOKEN/PROJECT/FILE');
}
