// The resumable download: resume from what is on disk, retry a broken connection, and refuse a short file.
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/features/render/download_service.dart';

/// A file kept in memory, standing in for the partial download on disk.
class MemoryFile implements DownloadFile {
  final List<int> bytes = [];

  @override
  int length() => bytes.length;

  @override
  void append(Uint8List chunk) => bytes.addAll(chunk);

  @override
  void reset() => bytes.clear();
}

/// A transport that answers from a script of chunks and can fail on demand.
class ScriptedTransport implements DownloadTransport {
  ScriptedTransport(this.script, {this.failTimes = 0, this.total});

  final List<Uint8List> script;
  int failTimes;
  final int? total;
  final List<int> askedFrom = [];
  int calls = 0;

  @override
  Future<DownloadChunk> fetch(String url, {int from = 0}) async {
    askedFrom.add(from);
    if (failTimes > 0) {
      failTimes -= 1;
      throw Exception('connection reset');
    }
    final index = calls.clamp(0, script.length - 1);
    calls += 1;
    return DownloadChunk(bytes: script[index], total: total ?? script.fold(0, (sum, chunk) => sum + chunk.length));
  }
}

Uint8List bytes(int n, int fill) => Uint8List.fromList(List<int>.filled(n, fill));

void main() {
  test('a download resumes from what is already on disk', () async {
    final file = MemoryFile()..append(bytes(4, 1));
    final transport = ScriptedTransport([bytes(6, 2)]);
    final download = ResumableDownload(transport: transport, file: file);
    final written = await download.run('/api/jobs/x/download/');
    expect(written, 10);
    expect(transport.askedFrom, [4], reason: 'the request starts where the file ends');
    expect(file.length(), 10);
  });

  test('a dropped connection is retried, and the retry starts where the file ends', () async {
    final file = MemoryFile();
    final transport = ScriptedTransport([bytes(5, 7)], failTimes: 2);
    final download = ResumableDownload(transport: transport, file: file, retries: 3);
    final written = await download.run('/x');
    expect(written, 5);
    expect(transport.askedFrom.first, 0);
    expect(transport.askedFrom.last, 0, reason: 'nothing was written before the failures, so nothing to resume');
  });

  test('a second request picks up after a partial write', () async {
    final file = MemoryFile();
    final transport = ScriptedTransport([bytes(3, 1), bytes(3, 2)]);
    final download = ResumableDownload(transport: transport, file: file);
    final written = await download.run('/x');
    expect(written, 6);
    expect(transport.askedFrom, [0, 3]);
    expect(file.bytes, [1, 1, 1, 2, 2, 2]);
  });

  test('progress is reported as a fraction of the total', () async {
    final file = MemoryFile();
    final seen = <double>[];
    final download = ResumableDownload(
      transport: ScriptedTransport([bytes(10, 3)]),
      file: file,
      onProgress: seen.add,
    );
    await download.run('/x');
    expect(seen.last, 1.0);
  });

  test('a server that refuses gives up with the reason', () async {
    final file = MemoryFile();
    final download = ResumableDownload(transport: _RefusingTransport(), file: file, retries: 0);
    await expectLater(download.run('/x'), throwsA(isA<DownloadError>()));
  });

  test('a file shorter than the server promised is an error, not a success', () async {
    final file = MemoryFile();
    final download = ResumableDownload(transport: _ShortTransport(), file: file, retries: 0);
    await expectLater(download.run('/x'), throwsA(isA<DownloadError>()));
  });
}

class _RefusingTransport implements DownloadTransport {
  @override
  Future<DownloadChunk> fetch(String url, {int from = 0}) async =>
      DownloadChunk(bytes: Uint8List(0), total: 10, status: 403);
}

class _ShortTransport implements DownloadTransport {
  int calls = 0;

  @override
  Future<DownloadChunk> fetch(String url, {int from = 0}) async {
    calls += 1;
    return calls == 1 ? DownloadChunk(bytes: bytes(4, 1), total: 10) : DownloadChunk(bytes: Uint8List(0), total: 10);
  }
}
