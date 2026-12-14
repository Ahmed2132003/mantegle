// Auth state and the one object that changes it.
//
// The controller owns the token: it writes it to the store on success, clears it on sign out, and signs the user out when the
// server says 401. Screens watch the state and never touch the client's token themselves.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api.dart';

class AuthState {
  const AuthState({this.account, this.token, this.busy = false, this.error});

  final Account? account;
  final String? token;
  final bool busy;
  final String? error;

  bool get signedIn => token != null && token!.isNotEmpty;

  AuthState copyWith({Account? account, String? token, bool? busy, String? error, bool clearError = false}) =>
      AuthState(
        account: account ?? this.account,
        token: token ?? this.token,
        busy: busy ?? this.busy,
        error: clearError ? null : (error ?? this.error),
      );
}

/// The client is a provider so a test can hand the app a fake one.
final apiClientProvider = Provider<ApiClient>((ref) => ApiClient());

final tokenStoreProvider = Provider<TokenStore>((ref) => PrefsTokenStore());

final authControllerProvider = NotifierProvider<AuthController, AuthState>(AuthController.new);

class AuthController extends Notifier<AuthState> {
  @override
  AuthState build() {
    // A cold start reads the stored token and puts it on the client before anything can call the API.
    _restore();
    return const AuthState();
  }

  ApiClient get _api => ref.read(apiClientProvider);
  TokenStore get _store => ref.read(tokenStoreProvider);

  Future<void> _restore() async {
    final stored = await _store.read();
    if (stored == null || stored.isEmpty) return;
    _api.token = stored;
    state = state.copyWith(token: stored);
  }

  Future<bool> login(String username, String password) => _run(() => _api.login(username, password));

  Future<bool> register(String username, String password, String email) =>
      _run(() => _api.register(username, password, email: email));

  Future<bool> _run(Future<Account> Function() call) async {
    state = state.copyWith(busy: true, clearError: true);
    try {
      final account = await call();
      _api.token = account.token;
      await _store.write(account.token);
      state = AuthState(account: account, token: account.token);
      return true;
    } catch (error) {
      final failure = apiErrorFrom(error);
      state = state.copyWith(busy: false, error: failure.message);
      return false;
    }
  }

  Future<void> signOut() async {
    _api.token = null;
    await _store.write(null);
    state = const AuthState();
  }

  /// Called when the server answers 401: the token is dead, so the app goes back to the sign-in screen with a reason.
  Future<void> expire(String message) async {
    _api.token = null;
    await _store.write(null);
    state = AuthState(error: message);
  }
}
