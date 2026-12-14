// The project list: what the app opens on once there is a token.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api.dart';
import '../../core/strings.dart';
import '../auth/auth_controller.dart';

/// The caller's projects, loaded once and refreshable. A 401 signs the user out instead of showing an error.
final projectsProvider = FutureProvider<List<Project>>((ref) async {
  final api = ref.watch(apiClientProvider);
  try {
    return await api.projects();
  } catch (error) {
    final failure = apiErrorFrom(error);
    if (failure.isUnauthorized) {
      await ref.read(authControllerProvider.notifier).expire(failure.message);
    }
    rethrow;
  }
});

class ProjectsScreen extends ConsumerWidget {
  const ProjectsScreen({super.key});

  Future<void> _create(BuildContext context, WidgetRef ref) async {
    final strings = context.strings;
    final controller = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(strings('newProject')),
        content: TextField(
          key: const Key('project-name-field'),
          controller: controller,
          autofocus: true,
          decoration: InputDecoration(labelText: strings('projectName')),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: Text(strings('cancel'))),
          FilledButton(
            key: const Key('create-project-button'),
            onPressed: () => Navigator.pop(context, controller.text.trim()),
            child: Text(strings('create')),
          ),
        ],
      ),
    );
    if (name == null || name.isEmpty) return;
    try {
      await ref.read(apiClientProvider).createProject(name);
      ref.invalidate(projectsProvider);
    } catch (error) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(apiErrorFrom(error).message)));
      }
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final strings = context.strings;
    final projects = ref.watch(projectsProvider);
    return Scaffold(
      appBar: AppBar(
        title: Text(strings('projects')),
        actions: [
          IconButton(
            key: const Key('sign-out-button'),
            tooltip: strings('signOut'),
            icon: const Icon(Icons.logout),
            onPressed: () => ref.read(authControllerProvider.notifier).signOut(),
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('new-project-fab'),
        onPressed: () => _create(context, ref),
        icon: const Icon(Icons.add),
        label: Text(strings('newProject')),
      ),
      body: projects.when(
        loading: () => Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const CircularProgressIndicator(),
              const SizedBox(height: 12),
              Text(strings('loading')),
            ],
          ),
        ),
        error: (error, _) => Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(apiErrorFrom(error).message, key: const Key('projects-error'), textAlign: TextAlign.center),
                const SizedBox(height: 12),
                FilledButton(
                  key: const Key('projects-retry'),
                  onPressed: () => ref.invalidate(projectsProvider),
                  child: Text(strings('retry')),
                ),
              ],
            ),
          ),
        ),
        data: (items) {
          if (items.isEmpty) {
            return Center(
              child: Text(strings('noProjects'), key: const Key('projects-empty')),
            );
          }
          return RefreshIndicator(
            onRefresh: () async => ref.invalidate(projectsProvider),
            child: ListView.separated(
              itemCount: items.length,
              separatorBuilder: (_, __) => const Divider(height: 1),
              itemBuilder: (context, index) {
                final project = items[index];
                return ListTile(
                  key: Key('project-${project.id}'),
                  leading: const Icon(Icons.movie_outlined),
                  title: Text(project.name),
                  subtitle: Text(project.updatedAt.toLocal().toString().split('.').first),
                );
              },
            ),
          );
        },
      ),
    );
  }
}
