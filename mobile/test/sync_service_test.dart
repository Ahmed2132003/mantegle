// Reading the server's answers, and deciding what the phone must leave alone.
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/features/projects/sync_service.dart';

void main() {
  test('a successful push reads the new version', () {
    final outcome = SyncOutcome.fromJson({'conflict': false, 'project': {'id': 'p1', 'version': 4}});
    expect(outcome.kind, SyncKind.pushed);
    expect(outcome.projectId, 'p1');
    expect(outcome.version, 4);
  });

  test('an import is an import, not a push', () {
    final outcome = SyncOutcome.fromJson({'id': 'p2', 'version': 1}, status: 201);
    expect(outcome.kind, SyncKind.imported);
    expect(outcome.projectId, 'p2');
  });

  test('a 409 is a conflict that names the copy and the server version', () {
    final outcome = SyncOutcome.fromJson({
      'conflict': true,
      'detail': 'this device started from version 1 and the project is at version 2; both copies were kept',
      'server_version': 2,
      'copy': {'id': 'copy-1'},
      'project': {'id': 'p1', 'version': 2},
    }, status: 409);
    expect(outcome.kind, SyncKind.conflict);
    expect(outcome.version, 2);
    expect(outcome.copyId, 'copy-1');
    expect(outcome.detail, contains('both copies were kept'));
  });

  test('a refusal carries the package message, not a generic one', () {
    final outcome = SyncOutcome.fromJson({'package': ['the package has no project.json']}, status: 400);
    expect(outcome.kind, SyncKind.failed);
    expect(outcome.detail, 'the package has no project.json');
  });

  test('the read-only keys are everything the phone does not edit', () {
    final job = {
      'template': 3,
      'canvas': [1080, 1920],
      'video': 'clip.mp4',
      't3': {'frame_style': 'skewed'},
      'elements': [
        {'type': 'text'},
      ],
      'texts': [
        {'text': 'hi'},
      ],
    };
    expect(readOnlyKeys(job, editable: {'t3'}), ['elements', 'texts']);
    expect(readOnlyKeys(job, editable: {'t3', 'elements', 'texts'}), isEmpty);
  });
}
