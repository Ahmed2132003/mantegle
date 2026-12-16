// The preview screen: the scrubber asks for frames, a frame is shown, and a refused still says why.
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/preview/preview_screen.dart';
import 'package:mantegle_mobile/features/preview/preview_service.dart';

/// A 1x1 transparent PNG: small enough to be a fixture, real enough for the decoder.
final Uint8List onePixelPng = Uint8List.fromList(const [
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
  0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
  0x42, 0x60, 0x82,
]);

class ScreenPreviewApi implements PreviewApi {
  ScreenPreviewApi({this.fail = false});

  final bool fail;
  final List<double> asked = [];
  int proxyCalls = 0;

  @override
  Future<Uint8List> still(Map<String, dynamic> cfg, double t) async {
    asked.add(t);
    if (fail) throw ApiException(502, 'the still could not be rendered');
    return onePixelPng;
  }

  @override
  Future<String> proxy(String assetId) async {
    proxyCalls += 1;
    return '/api/projects/p/preview/proxy/$assetId.mp4';
  }
}

void main() {
  testWidgets('opening the screen asks for the first frame and shows it', (tester) async {
    final api = ScreenPreviewApi();
    await tester.pumpWidget(MaterialApp(
      home: PreviewScreen(api: api, cfg: const {'template': 3}, duration: 4),
    ));
    await tester.runAsync(() async {
      await Future<void>.delayed(const Duration(milliseconds: 50));
    });
    await tester.pumpAndSettle();
    expect(api.asked, [0.0]);
    expect(find.byKey(const ValueKey('preview-frame')), findsOneWidget);
    expect(find.byKey(const ValueKey('preview-scrubber')), findsOneWidget);
  });

  testWidgets('dragging the scrubber moves the time and asks for that frame', (tester) async {
    final api = ScreenPreviewApi();
    await tester.pumpWidget(MaterialApp(
      home: PreviewScreen(api: api, cfg: const {'template': 3}, duration: 4),
    ));
    await tester.runAsync(() async {
      await Future<void>.delayed(const Duration(milliseconds: 50));
    });
    await tester.pumpAndSettle();
    final slider = find.byKey(const ValueKey('preview-scrubber'));
    await tester.drag(slider, const Offset(80, 0));
    await tester.pumpAndSettle();
    expect(api.asked.length, greaterThan(1), reason: 'the end of the drag asks for the frame it stopped on');
  });

  testWidgets('a still the server refuses is shown as its message', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: PreviewScreen(api: ScreenPreviewApi(fail: true), cfg: const {'template': 3}, duration: 4),
    ));
    await tester.pumpAndSettle();
    expect(find.text('the still could not be rendered'), findsOneWidget);
  });

  testWidgets('the play button is only there when there is a clip to play', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: PreviewScreen(api: ScreenPreviewApi(), cfg: const {'template': 3}, duration: 4),
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('preview-play')), findsNothing);

    await tester.pumpWidget(MaterialApp(
      home: PreviewScreen(
        api: ScreenPreviewApi(),
        cfg: const {'template': 3},
        duration: 4,
        assetId: 'asset-1',
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('preview-play')), findsOneWidget);
  });
}
