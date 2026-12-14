// Handing a finished render to the phone: the gallery, the share sheet, and the notification when it is ready.
//
// These three calls are platform plugins. Nothing in this repository can prove they work - they need a real device with a
// real gallery, a real share sheet and a real notification tray - so the services are thin wrappers with no logic of their
// own, and every screen takes the interface rather than the plugin. The tests use fakes; the plugins are first-run-on-device.
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:gal/gal.dart';
import 'package:share_plus/share_plus.dart';

/// The three things a person does with a finished render.
abstract class ShareService {
  /// Put the file in the phone's gallery. [album] groups renders together.
  Future<void> saveToGallery(String path, {String album = 'Mantegle'});

  /// Open the system share sheet with the file.
  Future<void> shareFile(String path, {String? text});

  /// Tell the user the render is done, when the app is not in front of them.
  Future<void> notifyDone(String title, String body);
}

/// The real one: gal, share_plus and flutter_local_notifications.
class PluginShareService implements ShareService {
  PluginShareService({FlutterLocalNotificationsPlugin? notifications})
      : _notifications = notifications ?? FlutterLocalNotificationsPlugin();

  final FlutterLocalNotificationsPlugin _notifications;
  bool _notificationsReady = false;

  @override
  Future<void> saveToGallery(String path, {String album = 'Mantegle'}) async {
    if (!await Gal.hasAccess(toAlbum: true)) {
      await Gal.requestAccess(toAlbum: true);
    }
    await Gal.putVideo(path, album: album);
  }

  @override
  Future<void> shareFile(String path, {String? text}) async {
    await SharePlus.instance.share(ShareParams(files: [XFile(path)], text: text));
  }

  @override
  Future<void> notifyDone(String title, String body) async {
    if (!_notificationsReady) {
      await _notifications.initialize(
        const InitializationSettings(
          android: AndroidInitializationSettings('@mipmap/ic_launcher'),
          iOS: DarwinInitializationSettings(),
        ),
      );
      _notificationsReady = true;
    }
    await _notifications.show(
      1,
      title,
      body,
      const NotificationDetails(
        android: AndroidNotificationDetails('mantegle-render', 'Renders',
            channelDescription: 'A render finished'),
        iOS: DarwinNotificationDetails(),
      ),
    );
  }
}
