// Opening a project that was made on the desktop (P51B).
//
// The phone can edit a subset of a project. Everything else it must show as read-only rather than pretend to understand:
// [readOnlyKeys] is the list of keys the phone will not touch, and the screen renders them disabled with a note.
import '../../core/api.dart';

/// What a push, a pull or an import came to.
enum SyncKind { pushed, imported, conflict, failed }

class SyncOutcome {
  const SyncOutcome({required this.kind, this.projectId = '', this.version = 0, this.copyId = '', this.detail = ''});

  factory SyncOutcome.fromJson(Map<String, dynamic> body, {int status = 200}) {
    if (status == 409) {
      final copy = body['copy'];
      return SyncOutcome(
        kind: SyncKind.conflict,
        projectId: (body['project'] is Map ? (body['project'] as Map)['id'] as String? : null) ?? '',
        version: (body['server_version'] as num?)?.toInt() ?? 0,
        copyId: copy is Map ? (copy['id'] as String? ?? '') : '',
        detail: body['detail'] as String? ?? '',
      );
    }
    if (status >= 400) {
      final package = body['package'];
      final detail = body['detail'];
      return SyncOutcome(
        kind: SyncKind.failed,
        detail: package is List && package.isNotEmpty
            ? '${package.first}'
            : (detail is String ? detail : 'the server refused the request'),
      );
    }
    final project = body['project'] is Map ? body['project'] as Map : body;
    return SyncOutcome(
      kind: status == 201 ? SyncKind.imported : SyncKind.pushed,
      projectId: project['id'] as String? ?? '',
      version: (project['version'] as num?)?.toInt() ?? 0,
    );
  }

  final SyncKind kind;
  final String projectId;
  final int version;
  final String copyId;
  final String detail;
}

/// The sync calls the phone makes. An interface, so the screen is tested without a server.
abstract class ProjectSyncApi {
  Future<SyncOutcome> push(String projectId, int baseVersion, List<int> packageBytes);

  Future<List<int>> pull(String projectId);

  Future<SyncOutcome> importPackage(List<int> packageBytes);
}

/// The real one, over the app's [ApiClient].
class HttpProjectSyncApi implements ProjectSyncApi {
  HttpProjectSyncApi(this.client);

  final ApiClient client;

  @override
  Future<SyncOutcome> push(String projectId, int baseVersion, List<int> packageBytes) async {
    final body = await client.postMultipart(
      '/api/projects/$projectId/sync/',
      fields: {'base_version': '$baseVersion'},
      fileBytes: packageBytes,
      filename: 'project.mtproj',
      acceptStatuses: const {200, 201, 400, 409},
    );
    return SyncOutcome.fromJson(body.json, status: body.status);
  }

  @override
  Future<List<int>> pull(String projectId) => client.getBytes('/api/projects/$projectId/package/');

  @override
  Future<SyncOutcome> importPackage(List<int> packageBytes) async {
    final body = await client.postMultipart(
      '/api/projects/import/',
      fields: const {},
      fileBytes: packageBytes,
      filename: 'project.mtproj',
      acceptStatuses: const {201, 400, 409},
    );
    return SyncOutcome.fromJson(body.json, status: body.status);
  }
}

/// The project keys the phone does not edit, in the order they appear in the project.
///
/// [editable] is what the phone's own screens can change (the manifest fields it renders); everything else in the job dict
/// is shown read-only, so a desktop-only module never looks editable and never gets silently dropped.
List<String> readOnlyKeys(Map<String, dynamic> job, {required Set<String> editable}) {
  final out = <String>[];
  for (final key in job.keys) {
    if (key == 'template' || key == 'canvas' || key == 'video') continue;
    if (editable.contains(key)) continue;
    out.add(key);
  }
  return out;
}
