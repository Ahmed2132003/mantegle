// The editor, as a person uses it: the cues are listed, a word can be changed and saved, and auto-captions needs a video.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mantegle_mobile/core/api.dart';
import 'package:mantegle_mobile/features/captions/captions_screen.dart';
import 'package:mantegle_mobile/features/captions/captions_service.dart';

class ScreenCaptionsApi implements CaptionsApi {
  ScreenCaptionsApi({this.cues = const [], this.failLoad = false});

  List<CaptionCue> cues;
  final bool failLoad;
  List<CaptionCue> saved = const [];
  int saves = 0;

  @override
  Future<List<CaptionCue>> load() async {
    if (failLoad) throw ApiException(500, 'the server fell over');
    return cues;
  }

  @override
  Future<List<CaptionCue>> save(List<CaptionCue> next, {String language = ''}) async {
    saves += 1;
    // Copies: the screen keeps the list it passed in and clears it when it re-renders, so holding the same object would
    // silently empty the record of what was sent.
    saved = List<CaptionCue>.of(next);
    cues = List<CaptionCue>.of(next);
    return next;
  }

  @override
  Future<String> startTranscription(String assetId) async => 'job-1';

  @override
  Future<JobState> job(String jobId) async => const JobState(id: 'job-1', phase: JobPhase.done);

  @override
  Future<List<CaptionCue>> applyTranscription(String jobId) async =>
      [const CaptionCue(start: 0, end: 1, text: 'from the engine')];
}

Future<void> pumpScreen(WidgetTester tester, CaptionsApi api, {String? assetId}) async {
  await tester.pumpWidget(MaterialApp(home: CaptionsScreen(api: api, assetId: assetId)));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the cues the server holds are listed with their times', (tester) async {
    final api = ScreenCaptionsApi(cues: const [
      CaptionCue(start: 0, end: 1.5, text: 'first line'),
      CaptionCue(start: 1.5, end: 3, text: 'second line'),
    ]);
    await pumpScreen(tester, api);
    expect(find.text('first line'), findsOneWidget);
    expect(find.text('second line'), findsOneWidget);
    expect(find.textContaining('0:00'), findsWidgets);
  });

  testWidgets('an edit is kept and sent when the save button is pressed', (tester) async {
    final api = ScreenCaptionsApi(cues: const [CaptionCue(start: 0, end: 1, text: 'first line')]);
    await pumpScreen(tester, api);
    await tester.enterText(find.byKey(const ValueKey('cue-text-0')), 'edited line');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('captions-save')));
    await tester.pumpAndSettle();
    expect(api.saves, 1);
    expect(api.saved.single.text, 'edited line');
  });

  testWidgets('a cue can be removed', (tester) async {
    final api = ScreenCaptionsApi(cues: const [
      CaptionCue(start: 0, end: 1, text: 'keep'),
      CaptionCue(start: 1, end: 2, text: 'drop'),
    ]);
    await pumpScreen(tester, api);
    await tester.tap(find.byKey(const ValueKey('cue-remove-1')));
    await tester.pumpAndSettle();
    expect(find.text('drop'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('captions-save')));
    await tester.pumpAndSettle();
    expect(api.saved.map((cue) => cue.text).toList(), ['keep']);
  });

  testWidgets('auto captions is refused without a video, and works with one', (tester) async {
    final api = ScreenCaptionsApi(cues: const []);
    await pumpScreen(tester, api);
    final button = tester.widget<FilledButton>(find.byKey(const ValueKey('captions-auto')));
    expect(button.onPressed, isNull, reason: 'there is nothing to transcribe yet');

    await pumpScreen(tester, api, assetId: 'asset-1');
    final enabled = tester.widget<FilledButton>(find.byKey(const ValueKey('captions-auto')));
    expect(enabled.onPressed, isNotNull);
  });

  testWidgets('an empty project says so instead of showing an empty list', (tester) async {
    await pumpScreen(tester, ScreenCaptionsApi(cues: const []));
    expect(find.text('No captions yet.'), findsOneWidget);
  });

  testWidgets('a load failure is shown, not swallowed', (tester) async {
    await pumpScreen(tester, ScreenCaptionsApi(failLoad: true));
    expect(find.textContaining('the server fell over'), findsOneWidget);
  });

  testWidgets('choosing a style reports it to the caller', (tester) async {
    final chosen = <String>[];
    await tester.pumpWidget(MaterialApp(
      home: CaptionsScreen(
        api: ScreenCaptionsApi(cues: const [CaptionCue(start: 0, end: 1, text: 'x')]),
        onStyleChanged: chosen.add,
      ),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('captions-style')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('bold').last);
    await tester.pumpAndSettle();
    expect(chosen, ['bold']);
  });
}
