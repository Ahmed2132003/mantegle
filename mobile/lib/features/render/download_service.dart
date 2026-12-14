// Downloading a finished render, and carrying on where a dropped connection stopped.
//
// The server serves the result with Range, so a download that dies at 70 % resumes at 70 %: the local file's length is the
// offset, the request asks for everything after it, and the bytes are appended. The transport and the file are interfaces
// so this logic is tested without a network or a disk.
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';

/// What one request for a file returned.
class DownloadChunk {
  const DownloadChunk({required this.bytes, required this.total, this.status = 200});

  final Uint8List bytes;

  /// The full size of the file, or 0 when the server did not say.
  final int total;
  final int status;
}

/// Where bytes come from.
abstract class DownloadTransport {
  /// The bytes of [url] from [from] onwards (a Range request), or the whole file when [from] is 0.
  Future<DownloadChunk> fetch(String url, {int from = 0});
}

/// Where the bytes go.
abstract class DownloadFile {
  int length();
  void append(Uint8List bytes);
  void reset();
}

/// The real transport: an authenticated GET with a Range header.
class HttpRangeTransport implements DownloadTransport {
  HttpRangeTransport({required this.baseUrl, this.token, Dio? dio})
      : _dio = dio ?? Dio(BaseOptions(baseUrl: baseUrl, receiveTimeout: const Duration(minutes: 10)));

  final String baseUrl;
  final String? token;
  final Dio _dio;

  @override
  Future<DownloadChunk> fetch(String url, {int from = 0}) async {
    final response = await _dio.get<List<int>>(
      url,
      options: Options(
        headers: {
          if (token != null) 'Authorization': 'Token $token',
          if (from > 0) 'Range': 'bytes=$from-',
        },
        responseType: ResponseType.bytes,
        validateStatus: (code) => code != null && code < 500,
      ),
    );
    final bytes = Uint8List.fromList(response.data ?? const <int>[]);
    final range = response.headers.value('content-range') ?? '';
    final total = _totalFromRange(range) ?? (from + bytes.length);
    return DownloadChunk(bytes: bytes, total: total, status: response.statusCode ?? 200);
  }

  static int? _totalFromRange(String header) {
    // "bytes 100-999/1000" -> 1000
    final slash = header.lastIndexOf('/');
    if (slash < 0) return null;
    return int.tryParse(header.substring(slash + 1).trim());
  }
}

/// The real file: a partial download on disk, appended to as bytes arrive.
class DiskDownloadFile implements DownloadFile {
  DiskDownloadFile(this.path);

  final String path;

  @override
  int length() {
    final file = File(path);
    return file.existsSync() ? file.lengthSync() : 0;
  }

  @override
  void append(Uint8List bytes) {
    File(path).writeAsBytesSync(bytes, mode: FileMode.append, flush: true);
  }

  @override
  void reset() {
    final file = File(path);
    if (file.existsSync()) file.deleteSync();
  }
}

/// A download that can be stopped, resumed, and retried.
class ResumableDownload {
  ResumableDownload({
    required this.transport,
    required this.file,
    this.retries = 3,
    this.onProgress,
  });

  final DownloadTransport transport;
  final DownloadFile file;
  final int retries;
  void Function(double progress)? onProgress;

  /// Download [url] into [file], resuming from whatever is already there. Returns the total bytes written.
  /// Throws [DownloadError] when the retries run out or the file is not the size the server promised.
  Future<int> run(String url) async {
    var attempts = 0;
    var total = 0;
    while (true) {
      final already = file.length();
      if (total > 0 && already >= total) return already;
      try {
        final chunk = await transport.fetch(url, from: already);
        if (chunk.status == 416 && total > 0 && already >= total) return already;
        if (chunk.status >= 400) {
          throw DownloadError('the server refused the download (${chunk.status})');
        }
        if (chunk.bytes.isNotEmpty) file.append(chunk.bytes);
        if (chunk.total > 0) total = chunk.total;
        final written = file.length();
        onProgress?.call(total > 0 ? (written / total).clamp(0, 1) : 0);
        if (total > 0 && written >= total) return written;
        if (chunk.bytes.isEmpty) {
          if (total > 0 && written < total) throw DownloadError('the download stopped at $written of $total bytes');
          return written;
        }
      } catch (error) {
        attempts += 1;
        if (attempts > retries) {
          throw DownloadError('the download failed after $attempts attempts: $error');
        }
      }
    }
  }
}

/// A download that could not be finished, with the reason a person can read.
class DownloadError implements Exception {
  DownloadError(this.message);

  final String message;

  @override
  String toString() => message;
}
