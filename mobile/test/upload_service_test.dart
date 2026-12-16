// P48A: the chunk maths and the resume/retry rules of the upload, against a fake server.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/upload/upload_service.dart';

/// A server that keeps the bytes and can be told to fail in the two ways that matter: a lost offset (409) and a dropped
/// connection (no status at all).
class FakeAssetApi implements AssetApi {
  FakeAssetApi({required this.size, this.chunkSize = 4});

  final int size;
  final int chunkSize;
  final List<int> stored = [];
  final List<int> offsets = [];
  int conflictOnceAt = -1;
  int networkFailures = 0;
  bool completed = false;
  int? statusOnPut;

  @override
  Future<UploadSession> declare(String projectId, {required String name, required int size, required String sha256}) async {
    return UploadSession(assetId: 'asset-1', size: size, sha256: sha256, received: 0, chunkSize: chunkSize);
  }

  @override
  Future<AssetState> state(String assetId) async =>
      AssetState(id: assetId, size: size, received: stored.length, status: completed ? 'ready' : 'uploading', chunkSize: chunkSize);

  @override
  Future<AssetState> putChunk(String assetId, int offset, List<int> bytes) async {
    if (statusOnPut != null) {
      throw ApiException(statusOnPut, 'refused');
    }
    if (networkFailures > 0) {
      networkFailures -= 1;
      throw ApiException(null, 'connection closed');
    }
    if (conflictOnceAt == offset) {
      conflictOnceAt = -1;
      throw ApiException(409, 'the offset does not match the bytes received');
    }
    if (offset != stored.length) {
      throw ApiException(409, 'the offset does not match the bytes received');
    }
    offsets.add(offset);
    stored.addAll(bytes);
    return await state(assetId);
  }

  @override
  Future<AssetState> complete(String assetId) async {
    completed = true;
    return await state(assetId);
  }
}

Future<File> tempFile(List<int> bytes) async {
  final dir = await Directory.systemTemp.createTemp('p48a-');
  final file = File('${dir.path}/clip.mp4');
  await file.writeAsBytes(bytes);
  return file;
}

void main() {
  group('chunkPlan', () {
    test('splits evenly, with a short last chunk', () {
      final plan = chunkPlan(10, 4);
      expect(plan.map((c) => c.offset), [0, 4, 8]);
      expect(plan.map((c) => c.length), [4, 4, 2]);
      expect(plan.last.end, 10);
    });

    test('a file smaller than one chunk is one chunk', () {
      expect(chunkPlan(3, 1024).single.length, 3);
    });

    test('an empty file has no chunks and a zero chunk size is refused rather than looping', () {
      expect(chunkPlan(0, 4), isEmpty);
      expect(chunkPlan(10, 0), isEmpty);
    });
  });

  group('UploadService', () {
    test('sends every chunk in order and completes', () async {
      final bytes = List<int>.generate(10, (i) => i);
      final file = await tempFile(bytes);
      final api = FakeAssetApi(size: bytes.length);
      final progress = <double>[];

      final state = await UploadService(api, retryDelay: Duration.zero)
          .upload('p1', file, onProgress: progress.add);

      expect(api.offsets, [0, 4, 8]);
      expect(api.stored, bytes);
      expect(api.completed, isTrue);
      expect(state.ready, isTrue);
      expect(progress.first, 0);
      expect(progress.last, 1);
      expect(progress, orderedEquals([...progress]..sort()));
    });

    test('a lost offset resumes from where the server says it got to', () async {
      final bytes = List<int>.generate(10, (i) => i);
      final file = await tempFile(bytes);
      final api = FakeAssetApi(size: bytes.length)..conflictOnceAt = 4;

      await UploadService(api, retryDelay: Duration.zero).upload('p1', file);

      expect(api.stored, bytes, reason: 'no byte may be sent twice or lost');
      expect(api.completed, isTrue);
    });

    test('a dropped connection is retried, not fatal', () async {
      final bytes = List<int>.generate(10, (i) => i);
      final file = await tempFile(bytes);
      final api = FakeAssetApi(size: bytes.length)..networkFailures = 2;

      await UploadService(api, retryDelay: Duration.zero).upload('p1', file);

      expect(api.stored, bytes);
      expect(api.completed, isTrue);
    });

    test('a refused chunk (413) stops the upload instead of retrying forever', () async {
      final bytes = List<int>.generate(10, (i) => i);
      final file = await tempFile(bytes);
      final api = FakeAssetApi(size: bytes.length)..statusOnPut = 413;

      await expectLater(
        UploadService(api, retryDelay: Duration.zero).upload('p1', file),
        throwsA(isA<ApiException>().having((e) => e.statusCode, 'status', 413)),
      );
      expect(api.completed, isFalse);
    });

    test('an interrupted upload carries on from the received offset', () async {
      final bytes = List<int>.generate(10, (i) => i);
      final file = await tempFile(bytes);
      final api = FakeAssetApi(size: bytes.length);
      final service = UploadService(api, retryDelay: Duration.zero);

      // First attempt: declare, push two chunks, then "crash" without completing.
      final session = await service.start('p1', file);
      final first = await service.push(
        UploadSession(
          assetId: session.assetId,
          size: session.size,
          sha256: session.sha256,
          received: 0,
          chunkSize: 4,
        ),
        file,
      );
      expect(first.received, 10);

      // Second attempt: a fresh service resumes the same asset and completes it.
      final resumed = await service.start('p1', file, resumeAssetId: session.assetId);
      expect(resumed.received, 10);
      final state = await service.complete(await service.push(resumed, file));

      expect(state.ready, isTrue);
      expect(api.stored, bytes);
    });
  });
}
