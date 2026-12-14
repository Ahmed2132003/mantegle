// The template picker: what the server says exists, with the ones that cannot run yet shown as coming soon.
import 'package:flutter/material.dart';

import 'templates_service.dart';

class TemplatePicker extends StatelessWidget {
  const TemplatePicker({
    super.key,
    required this.templates,
    required this.selectedId,
    required this.onSelect,
    required this.arabic,
    this.comingSoonLabel = 'Coming soon',
    this.emptyLabel = 'The server has no templates yet.',
  });

  final List<TemplateInfo> templates;
  final int? selectedId;
  final ValueChanged<TemplateInfo> onSelect;
  final bool arabic;
  final String comingSoonLabel;
  final String emptyLabel;

  @override
  Widget build(BuildContext context) {
    if (templates.isEmpty) {
      return Padding(
        padding: const EdgeInsets.all(24),
        child: Text(emptyLabel, textAlign: TextAlign.center),
      );
    }
    return ListView.separated(
      shrinkWrap: true,
      itemCount: templates.length,
      separatorBuilder: (_, __) => const SizedBox(height: 8),
      itemBuilder: (context, index) {
        final template = templates[index];
        final selected = template.id == selectedId;
        return Card(
          margin: EdgeInsets.zero,
          color: selected ? Theme.of(context).colorScheme.secondaryContainer : null,
          child: ListTile(
            key: ValueKey('template-${template.id}'),
            enabled: !template.comingSoon,
            leading: CircleAvatar(child: Text('${template.id}')),
            title: Text(template.name),
            subtitle: Text(template.desc.isEmpty ? comingSoonLabel : template.desc),
            trailing: template.comingSoon
                ? Chip(label: Text(comingSoonLabel))
                : (selected ? const Icon(Icons.check) : const Icon(Icons.chevron_right)),
            onTap: template.comingSoon ? null : () => onSelect(template),
          ),
        );
      },
    );
  }
}
