# Change Log

All notable changes to the `dafintellisense` extension are documented in this file.

The format is based on Keep a Changelog.

## [0.0.1] - 2026-02-11

### Added

- DAF component autocompletion for PHP and HTML files.
- Go to Definition for DAF component tags.
- Hover documentation rendering for component summary, parameters, and source.
- Namespace support through `daf.namespaces` configuration.
- Startup component indexing from:
- local views root
- configured namespaces
- vendor PHAR discovery (`vendor/**/*.phar`, `Components` root)
- PHAR source extraction to cache for navigation and hover parsing.
