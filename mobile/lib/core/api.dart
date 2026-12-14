// The server contract, in one place: environment, errors, the typed client, and the token store.
//
// Everything the app knows about the API lives here, so a screen never builds a URL or reads a raw response.
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Where the app talks to, and what it is called.
///
/// The base URL comes from the build, not from the code:
///   flutter run --dart-define=API_BASE_URL=http://10.0.2.2:8000
/// (10.0.2.2 is the host machine as seen from the Android emulator; on a phone use the machine's LAN address).
class AppEnv {
  const AppEnv._();

  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://10.0.2.2:8000',
  );
  static const Duration requestTimeout = Duration(seconds: 30);
}

/// A failed call, with what the server said and the status it said it with.
class ApiException implements Exception {
  ApiException(this.statusCode, this.message, {this.details});

  final int? statusCode;
  final String message;
  final Map<String, dynamic>? details;

  /// A 401 means the token is gone or wrong: the app must sign the user out, not show a retry button.
  bool get isUnauthorized => statusCode == 401;

  @override
  String toString() => message;
}

/// Turns any Dio failure into an [ApiException] with a message a person can read.
ApiException apiErrorFrom(Object error) {
  if (error is ApiException) return error;
  if (error is DioException) {
    final response = error.response;
    final data = response?.data;
    if (data is Map<String, dynamic>) {
      final detail = data['detail'];
      if (detail is String && detail.isNotEmpty) {
        // A 502 from the engine carries both what failed and why; the reason is the part that tells the user anything.
        final reason = data['reason'];
        final message = reason is String && reason.isNotEmpty ? '$detail: $reason' : detail;
        return ApiException(response?.statusCode, message, details: data);
      }
      // DRF field errors: {"name": ["a file name is required"]} or {"cfg": [{...}]}
      for (final entry in data.entries) {
        final value = entry.value;
        if (value is List && value.isNotEmpty) {
          final first = value.first;
          final text = first is Map ? (first['message'] ?? first.toString()) : first.toString();
          final field = entry.key;
          return ApiException(response?.statusCode, '$text ($field)', details: data);
        }
        if (value is String) {
          final field = entry.key;
          return ApiException(response?.statusCode, '$value ($field)', details: data);
        }
      }
    }
    switch (error.type) {
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
        return ApiException(null, 'The server took too long to answer.');
      case DioExceptionType.connectionError:
        return ApiException(null, 'Cannot reach the server at ${AppEnv.apiBaseUrl}.');
      default:
        return ApiException(response?.statusCode, error.message ?? 'The request failed.');
    }
  }
  return ApiException(null, error.toString());
}

/// One project as the server returns it.
class Project {
  const Project({required this.id, required this.name, required this.updatedAt});

  factory Project.fromJson(Map<String, dynamic> json) => Project(
        id: json['id'] as String,
        name: json['name'] as String,
        updatedAt: DateTime.tryParse(json['updated_at'] as String? ?? '') ?? DateTime.fromMillisecondsSinceEpoch(0),
      );

  final String id;
  final String name;
  final DateTime updatedAt;
}

/// The account as the server returns it after login.
class Account {
  const Account({required this.id, required this.username, required this.email, required this.token});

  factory Account.fromJson(Map<String, dynamic> json) => Account(
        id: json['id'] as int,
        username: json['username'] as String,
        email: json['email'] as String? ?? '',
        token: json['token'] as String? ?? '',
      );

  final int id;
  final String username;
  final String email;
  final String token;
}

/// The typed client: one method per endpoint the app uses, nothing else.
class ApiClient {
  ApiClient({Dio? dio, this.token})
      : _dio = dio ??
            Dio(BaseOptions(
              baseUrl: AppEnv.apiBaseUrl,
              connectTimeout: AppEnv.requestTimeout,
              receiveTimeout: AppEnv.requestTimeout,
              contentType: 'application/json',
            ));

  final Dio _dio;
  String? token;

  Options get _auth => Options(headers: {if (token != null) 'Authorization': 'Token $token'});

  Future<Account> register(String username, String password, {String email = ''}) async {
    return _account(await _post('/api/auth/register/', {
      'username': username,
      'password': password,
      if (email.isNotEmpty) 'email': email,
    }));
  }

  Future<Account> login(String username, String password) async {
    return _account(await _post('/api/auth/login/', {'username': username, 'password': password}));
  }

  Future<Map<String, dynamic>> me() async => await _get('/api/auth/me/');

  Future<List<Project>> projects() async {
    final list = await _getList('/api/projects/');
    return list.map((item) => Project.fromJson(item)).toList();
  }

  Future<Project> createProject(String name) async {
    final json = await _post('/api/projects/', {'name': name});
    return Project.fromJson(json);
  }

  /// The raw calls the upload service needs: JSON in, JSON out, and bytes up.
  Future<Map<String, dynamic>> getJson(String path) => _get(path);

  Future<List<Map<String, dynamic>>> getJsonList(String path) => _getList(path);

  Future<Map<String, dynamic>> postJson(String path, Map<String, dynamic> body) => _post(path, body);

  Future<Map<String, dynamic>> putJson(String path, Map<String, dynamic> body) async {
    try {
      final response = await _dio.put<Map<String, dynamic>>(path, data: body, options: _auth);
      return response.data ?? <String, dynamic>{};
    } catch (error) {
      throw apiErrorFrom(error);
    }
  }

  /// A GET whose answer is a file (a job result), not JSON.
  Future<Uint8List> getBytes(String path) async {
    try {
      final response = await _dio.get<List<int>>(
        path,
        options: Options(
          headers: {if (token != null) 'Authorization': 'Token $token'},
          responseType: ResponseType.bytes,
        ),
      );
      return Uint8List.fromList(response.data ?? const <int>[]);
    } catch (error) {
      throw apiErrorFrom(error);
    }
  }

  /// A multipart POST (a package upload). Answers that the caller expects are returned as JSON with their status, so a
  /// 409 conflict can be read rather than thrown.
  Future<({int status, Map<String, dynamic> json})> postMultipart(
    String path, {
    required Map<String, String> fields,
    required List<int> fileBytes,
    required String filename,
    Set<int> acceptStatuses = const {200, 201},
  }) async {
    try {
      final form = FormData.fromMap({
        ...fields,
        'package': MultipartFile.fromBytes(fileBytes, filename: filename),
      });
      final response = await _dio.post<Map<String, dynamic>>(
        path,
        data: form,
        options: Options(
          headers: {if (token != null) 'Authorization': 'Token $token'},
          validateStatus: (code) => code != null && acceptStatuses.contains(code),
        ),
      );
      return (status: response.statusCode ?? 0, json: response.data ?? <String, dynamic>{});
    } catch (error) {
      throw apiErrorFrom(error);
    }
  }

  /// A POST whose answer is bytes (a PNG still), not JSON.
  Future<Uint8List> postBytes(String path, Map<String, dynamic> body) async {
    try {
      final response = await _dio.post<List<int>>(
        path,
        data: body,
        options: Options(
          headers: {if (token != null) 'Authorization': 'Token $token'},
          responseType: ResponseType.bytes,
        ),
      );
      return Uint8List.fromList(response.data ?? const <int>[]);
    } catch (error) {
      throw apiErrorFrom(error);
    }
  }

  Future<Map<String, dynamic>> putBytes(String path, List<int> bytes) async {
    try {
      final response = await _dio.put<Map<String, dynamic>>(
        path,
        data: Stream.fromIterable([bytes]),
        options: Options(
          headers: {
            if (token != null) 'Authorization': 'Token $token',
            'Content-Type': 'application/octet-stream',
            'Content-Length': bytes.length,
          },
        ),
      );
      return response.data ?? <String, dynamic>{};
    } catch (error) {
      throw apiErrorFrom(error);
    }
  }

  Account _account(Map<String, dynamic> json) => Account.fromJson(json);

  Future<Map<String, dynamic>> _post(String path, Map<String, dynamic> body) async {
    try {
      final response = await _dio.post<Map<String, dynamic>>(path, data: body, options: _auth);
      return response.data ?? <String, dynamic>{};
    } catch (error) {
      throw apiErrorFrom(error);
    }
  }

  Future<Map<String, dynamic>> _get(String path) async {
    try {
      final response = await _dio.get<Map<String, dynamic>>(path, options: _auth);
      return response.data ?? <String, dynamic>{};
    } catch (error) {
      throw apiErrorFrom(error);
    }
  }

  Future<List<Map<String, dynamic>>> _getList(String path) async {
    try {
      final response = await _dio.get<List<dynamic>>(path, options: _auth);
      return (response.data ?? const [])
          .whereType<Map<String, dynamic>>()
          .toList(growable: false);
    } catch (error) {
      throw apiErrorFrom(error);
    }
  }
}

/// Where the token is kept between launches.
abstract class TokenStore {
  Future<String?> read();
  Future<void> write(String? token);
}

/// The real one: shared_preferences. Tests use [InMemoryTokenStore].
class PrefsTokenStore implements TokenStore {
  static const String _key = 'mantegle.token';

  @override
  Future<String?> read() async => (await SharedPreferences.getInstance()).getString(_key);

  @override
  Future<void> write(String? token) async {
    final prefs = await SharedPreferences.getInstance();
    if (token == null || token.isEmpty) {
      await prefs.remove(_key);
    } else {
      await prefs.setString(_key, token);
    }
  }
}

/// A store that keeps the token in memory: what the widget tests and a signed-out cold start use.
class InMemoryTokenStore implements TokenStore {
  InMemoryTokenStore([this._token]);

  String? _token;

  @override
  Future<String?> read() async => _token;

  @override
  Future<void> write(String? token) async => _token = token;
}
