// The proxy, played by the platform's own video player.
//
// A preview does not need the original file: the server makes a 540p copy and serves it with Range, so the phone can play
// it while it is still arriving. Widget tests never build this widget; it needs a real platform channel.
import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

class ProxyPlayer extends StatefulWidget {
  const ProxyPlayer({super.key, required this.url, this.autoPlay = true});

  final String url;
  final bool autoPlay;

  @override
  State<ProxyPlayer> createState() => _ProxyPlayerState();
}

class _ProxyPlayerState extends State<ProxyPlayer> {
  VideoPlayerController? _player;
  String? _error;

  @override
  void initState() {
    super.initState();
    final controller = VideoPlayerController.networkUrl(Uri.parse(widget.url));
    _player = controller;
    controller.initialize().then((_) {
      if (!mounted) return;
      setState(() {});
      if (widget.autoPlay) controller.play();
    }).catchError((Object error) {
      if (!mounted) return;
      setState(() => _error = '$error');
    });
  }

  @override
  void dispose() {
    _player?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final player = _player;
    if (_error != null) {
      return Center(child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)));
    }
    if (player == null || !player.value.isInitialized) {
      return const Center(child: CircularProgressIndicator());
    }
    return AspectRatio(
      aspectRatio: player.value.aspectRatio,
      child: Stack(
        alignment: Alignment.bottomCenter,
        children: [
          VideoPlayer(player),
          VideoProgressIndicator(player, allowScrubbing: true, padding: const EdgeInsets.only(top: 8)),
        ],
      ),
    );
  }
}
