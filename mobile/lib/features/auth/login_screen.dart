// The sign-in / sign-up screen. One form, two modes, and the server's message shown as it came.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api.dart';
import '../../core/strings.dart';
import 'auth_controller.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _username = TextEditingController();
  final _password = TextEditingController();
  final _email = TextEditingController();
  bool _registering = false;

  @override
  void dispose() {
    _username.dispose();
    _password.dispose();
    _email.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final auth = ref.read(authControllerProvider.notifier);
    if (_registering) {
      await auth.register(_username.text.trim(), _password.text, _email.text.trim());
    } else {
      await auth.login(_username.text.trim(), _password.text);
    }
  }

  @override
  Widget build(BuildContext context) {
    final strings = context.strings;
    final state = ref.watch(authControllerProvider);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Form(
                key: _formKey,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      strings('appTitle'),
                      style: Theme.of(context).textTheme.headlineMedium,
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      AppEnv.apiBaseUrl,
                      style: Theme.of(context).textTheme.bodySmall,
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 24),
                    TextFormField(
                      key: const Key('username-field'),
                      controller: _username,
                      textInputAction: TextInputAction.next,
                      decoration: InputDecoration(labelText: strings('username')),
                      validator: (value) =>
                          (value ?? '').trim().isEmpty ? strings('usernameRequired') : null,
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      key: const Key('password-field'),
                      controller: _password,
                      obscureText: true,
                      textInputAction: _registering ? TextInputAction.next : TextInputAction.done,
                      onFieldSubmitted: (_) => _submit(),
                      decoration: InputDecoration(labelText: strings('password')),
                      validator: (value) => (value ?? '').isEmpty ? strings('passwordRequired') : null,
                    ),
                    if (_registering) ...[
                      const SizedBox(height: 12),
                      TextFormField(
                        key: const Key('email-field'),
                        controller: _email,
                        keyboardType: TextInputType.emailAddress,
                        decoration: InputDecoration(labelText: strings('email')),
                      ),
                    ],
                    const SizedBox(height: 20),
                    FilledButton(
                      key: const Key('submit-button'),
                      onPressed: state.busy ? null : _submit,
                      child: state.busy
                          ? const SizedBox(
                              height: 20,
                              width: 20,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : Text(strings(_registering ? 'signUp' : 'signIn')),
                    ),
                    const SizedBox(height: 8),
                    TextButton(
                      key: const Key('switch-mode-button'),
                      onPressed: state.busy
                          ? null
                          : () => setState(() => _registering = !_registering),
                      child: Text(strings(_registering ? 'switchToLogin' : 'switchToRegister')),
                    ),
                    if (state.error != null) ...[
                      const SizedBox(height: 12),
                      Text(
                        state.error!,
                        key: const Key('auth-error'),
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Theme.of(context).colorScheme.error),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
