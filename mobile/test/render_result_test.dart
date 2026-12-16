// The finished-render screen, with a fake share service: what it calls, and what it says when a call fails.
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/features/render/download_service.dart';
import 'package:mantegle_mobile/features/render/render_result.dart';
import 'package:mantegle_mobile/features/render/share_service.dart';

class FakeShareService implements ShareService {
  FakeShareService({this.fail = false});

  final bool fail;
  final List<String> gallery = [];
  final List<String> shared = [];
  final List<String> notified = [];

  @override
  Future<void> saveToGallery(String path, {String album = 'Mantegle'}) async {
    if (fail) throw Exception('the gallery said no');
    gallery.add(path);
  }

  @override
  Future<void> shareFile(String path, {String? text}) async {
    if (fail) throw Exception('no share sheet here');
    shared.add(path);
  }

  @override
  Future<void> notifyDone(String title, String body) async => notified.add(title);
}

class FakeFile implements DownloadFile {
  FakeFile(this.bytes);

  final List<int> bytes;

  @override
  int length() => bytes.length;

  @override
  void append(Uint8List chunk) => bytes.addAll(chunk);

  @override
  void reset() => bytes.clear();
}

class EmptyTransport implements DownloadTransport {
  @override
  Future<DownloadChunk> fetch(String url, {int from = 0}) async => DownloadChunk(bytes: Uint8List(0), total: from);
}

Future<void> pumpResult(WidgetTester tester, ShareService share) async {
  await tester.pumpWidget(MaterialApp(
    home: RenderResultScreen(
      share: share,
      download: ResumableDownload(transport: EmptyTransport(), file: FakeFile([])),
      filePath: '/downloads/render.mp4',
    ),
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('saving to the gallery calls the service with the file', (tester) async {
    final share = FakeShareService();
    await pumpResult(tester, share);
    await tester.tap(find.byKey(const ValueKey('result-gallery')));
    await tester.pumpAndSettle();
    expect(share.gallery, ['/downloads/render.mp4']);
    expect(find.byKey(const ValueKey('result-done')), findsOneWidget);
  });

  testWidgets('sharing calls the service with the file', (tester) async {
    final share = FakeShareService();
    await pumpResult(tester, share);
    await tester.tap(find.byKey(const ValueKey('result-share')));
    await tester.pumpAndSettle();
    expect(share.shared, ['/downloads/render.mp4']);
  });

  testWidgets('a gallery that refuses shows the reason instead of claiming success', (tester) async {
    final share = FakeShareService(fail: true);
    await pumpResult(tester, share);
    await tester.tap(find.byKey(const ValueKey('result-gallery')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('result-error')), findsOneWidget);
    expect(find.textContaining('the gallery said no'), findsOneWidget);
    expect(find.byKey(const ValueKey('result-done')), findsNothing);
  });
}
