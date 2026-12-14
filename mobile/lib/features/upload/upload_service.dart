// Uploading a video to the server, in chunks that can be resumed (P48A).
//
// The server's contract (P45A): declare name/size/sha256, then PUT chunks at an offset that must equal the bytes already
// received, then complete. That offset rule is what makes this resumable: after any interruption we ask the server where it
// got to and carry on from there, instead of starting a 200 MB upload again.
import 'dart:io';

import 'package:crypto/crypto.dart';

import '../../core/api.dart';

/// One slice of the file to send.
class Chunk {
  const Chunk(this.offset, this.length);

  final int offset;
  final int length;

  int get end => offset + length;
}

/// The slices of a file, in order. A zero-byte file has no chunks; the last one is short.
List<Chunk> chunkPlan(int size, int chunkSize) {
  if (size <= 0 || chunkSize <= 0) return const [];
  final out = <Chunk>[];
  for (var offset = 0; offset < size; offset += chunkSize) {
    final length = (size - offset) < chunkSize ? (size - offset) : chunkSize;
    out.add(Chunk(offset, length));
  }
  return out;
}

/// Where an upload stands, as the server reports it.
class AssetState {
  const AssetState({
    required this.id,
    required this.size,
    required this.received,
    required this.status,
    this.chunkSize = 1024 * 1024,
  });

  factory AssetState.fromJson(Map<String, dynamic> json) => AssetState(
        id: json['id'] as String,
        size: (json['size'] as num).toInt(),
        received: (json['received'] as num?)?.toInt() ?? 0,
        status: json['status'] as String? ?? 'uploading',
        chunkSize: (json['chunk_size'] as num?)?.toInt() ?? 1024 * 1024,
      );

  final String id;
  final int size;
  final int received;
  final String status;
  final int chunkSize;

  bool get ready => status == 'ready';
}

/// An upload that has been declared to the server and is waiting for its chunks.
class UploadSession {
  const UploadSession({
    required this.assetId,
    required this.size,
    required this.sha256,
    required this.received,
    this.chunkSize = 1024 * 1024,
  });

  final String assetId;
  final int size;
  final String sha256;
  final int received;

  /// What the server accepts in one PUT. It is the server's number, not the app's: it changes with the server's limits.
  final int chunkSize;
}

/// The four calls an upload needs. A fake implementation is what the tests use; [HttpAssetApi] is the real one.
abstract class AssetApi {
  Future<UploadSession> declare(String projectId, {required String name, required int size, required String sha256});

  Future<AssetState> state(String assetId);

  Future<AssetState> putChunk(String assetId, int offset, List<int> bytes);

  Future<AssetState> complete(String assetId);
}

/// The real one, over the app's API client.
class HttpAssetApi implements AssetApi {
  HttpAssetApi(this._api);

  final ApiClient _api;

  @override
  Future<UploadSession> declare(String projectId, {required String name, required int size, required String sha256}) async {
    final json = await _api.postJson('/api/projects/$projectId/assets/', {'name': name, 'size': size, 'sha256': sha256});
    return UploadSession(
      assetId: json['id'] as String,
      size: size,
      sha256: sha256,
      received: (json['received'] as num?)?.toInt() ?? 0,
      chunkSize: (json['chunk_size'] as num?)?.toInt() ?? 1024 * 1024,
    );
  }

  @override
  Future<AssetState> state(String assetId) async => AssetState.fromJson(await _api.getJson('/api/assets/$assetId/'));

  @override
  Future<AssetState> putChunk(String assetId, int offset, List<int> bytes) async =>
      AssetState.fromJson(await _api.putBytes('/api/assets/$assetId/chunks/?offset=$offset', bytes));

  @override
  Future<AssetState> complete(String assetId) async =>
      AssetState.fromJson(await _api.postJson('/api/assets/$assetId/complete/', const {}));
}

/// Uploads one file, resuming where the server says it got to, retrying what is worth retrying.
class UploadService {
  UploadService(this._api, {this.maxRetries = 4, this.retryDelay = const Duration(seconds: 1)});

  final AssetApi _api;

  /// How many times a failed chunk is retried before the upload gives up. A network drop usually recovers in one.
  final int maxRetries;
  final Duration retryDelay;

  /// The sha256 of bytes already in memory: what the proof tool uses to compare a download with its original.
  static String sha256Bytes(List<int> bytes) => sha256.convert(bytes).toString();

  /// The sha256 the server will check at the end. Streamed, so a 200 MB file is never held in memory.
  static Future<String> sha256OfFile(String path) async {
    final digest = await sha256.bind(File(path).openRead()).first;
    return digest.toString();
  }

  /// Declares the file and returns the session, ready for [push]. Passing [resumeAssetId] adopts an upload that already
  /// exists instead (that is what the app does after a crash: the asset list says which one was unfinished).
  Future<UploadSession> start(String projectId, File file, {String? resumeAssetId}) async {
    if (resumeAssetId != null) {
      final state = await _api.state(resumeAssetId);
      return UploadSession(
        assetId: state.id,
        size: state.size,
        sha256: await sha256OfFile(file.path),
        received: state.received,
        chunkSize: state.chunkSize,
      );
    }
    final size = await file.length();
    final digest = await sha256OfFile(file.path);
    return _api.declare(projectId, name: _baseName(file.path), size: size, sha256: digest);
  }

  /// Sends every chunk from [UploadSession.received] to the end, reporting 0..1 as it goes.
  ///
  /// A 409 means the server's offset moved (another attempt landed first, or a chunk was lost on the way back), so the
  /// server's number wins and the loop continues from it. A failure with no status is a network problem: retried, with the
  /// same offset, up to [maxRetries]. Anything else (401, 413, 400) is final and thrown.
  Future<UploadSession> push(
    UploadSession session,
    File file, {
    void Function(double progress)? onProgress,
  }) async {
    var received = session.received;
    final chunks = chunkPlan(session.size, session.chunkSize);
    onProgress?.call(session.size == 0 ? 1 : received / session.size);

    var index = 0;
    while (received < session.size) {
      // Skip the chunks that are already on the server.
      while (index < chunks.length && chunks[index].end <= received) {
        index += 1;
      }
      if (index >= chunks.length) break;
      final chunk = chunks[index];
      final bytes = await _readChunk(file, chunk);
      var attempt = 0;
      while (true) {
        try {
          final state = await _api.putChunk(session.assetId, chunk.offset, bytes);
          received = state.received;
          onProgress?.call(session.size == 0 ? 1 : received / session.size);
          index += 1;
          break;
        } on ApiException catch (error) {
          if (error.statusCode == 409) {
            final state = await _api.state(session.assetId);
            received = state.received;
            index = 0; // re-align against the server's offset
            break;
          }
          final retryable = error.statusCode == null || error.statusCode! >= 500;
          attempt += 1;
          if (!retryable || attempt > maxRetries) rethrow;
          await Future<void>.delayed(retryDelay * attempt);
        }
      }
    }
    return UploadSession(
      assetId: session.assetId,
      size: session.size,
      sha256: session.sha256,
      received: received,
      chunkSize: session.chunkSize,
    );
  }

  /// Closes the upload: the server checks size and sha256 and only then says `ready`.
  Future<AssetState> complete(UploadSession session) => _api.complete(session.assetId);

  /// Start (or resume) and finish, in one call: what a screen uses.
  Future<AssetState> upload(String projectId, File file, {void Function(double)? onProgress, String? resumeAssetId}) async {
    final session = await start(projectId, file, resumeAssetId: resumeAssetId);
    final pushed = await push(session, file, onProgress: onProgress);
    final state = await complete(pushed);
    onProgress?.call(1);
    return state;
  }

  Future<List<int>> _readChunk(File file, Chunk chunk) async {
    final handle = await file.open();
    try {
      await handle.setPosition(chunk.offset);
      return await handle.read(chunk.length);
    } finally {
      await handle.close();
    }
  }

  static String _baseName(String path) => path.split(Platform.pathSeparator).last;
}
