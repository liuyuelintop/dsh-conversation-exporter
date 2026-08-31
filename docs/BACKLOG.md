# Backlog

Completed in V0.2.0:

- Make transcript previews resilient to unbalanced Markdown fences so later sections do
  not inherit an unintended code block.
- Disambiguate literal `## Human` and `## Assistant` message content from exporter section
  boundaries.

Completed in V0.3.0:

- Select and export one or more whole conversation turns without changing the fast
  full-session export path.
- Keep selector previews and filtering on the host privacy boundary.

Completed after V0.3.0:

- Replace caller-addressed export routes with DSH Host-bound view Remotes so every physical
  view can export only its own current conversation.
