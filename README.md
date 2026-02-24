# Daf - IntelliSense

`dafintellisense` adds IntelliSense for DAF component tags in PHP view files.

## Features

- Works only in `*.view.php` files.
- Component tag completion when typing `<...`.
- Supports simple and namespaced component tags, for example:
  - `<Alert />`
  - `<Components\Alert />`
  - `<App\Views\Components\Alert />`
- Go to Definition (`Ctrl/Cmd+Click`) on component tag names.
- Hover documentation for component tags.
- Parameter autocomplete inside DAF opening tags.
  - Triggered after typing space inside the tag.
  - Prioritizes DAF params in suggestions.
  - Hides params already used in the same tag.
- Parameter hover tooltip when hovering attribute names.
- Parameter spelling diagnostics for uppercase DAF attributes.
  - Warns on unknown params.
  - Offers quick fix suggestions (Did you mean ...).

## DAF Doc Tags

The extension reads component docs from PHP docblocks and supports:

- `@daf-summary`
- `@daf-param`
- `@daf-note`

Example:

```php
/**
 * @daf-summary Alert box component.
 * @daf-param Message string required - Text to display
 * @daf-param Type string optional default="info" - Visual style
 * @daf-note Use short, actionable messages.
 */
class Alert extends Component {}
```

## Tag Coloring

For recognized DAF tags in `*.view.php`:

- Namespace part is colored white.
- Final component name is colored by `daf.tagNameColor` (default `#4ec9b0`).

## Extension Settings

- `daf.namespaces` (`string[]`): Additional component namespaces.
  - Examples: `views\\Shared\\*`, `Shared\\*`, `Auth\\Login`
- `daf.tagNameColor` (`string`): Color for the component name segment.
- `daf.skipPhars` (`string[]`): PHAR files to skip during indexing (file names or path fragments).
  - Example: `["LegacyPackage.phar", "vendor/private/BigPack.phar"]`

## Requirements

- PHP must be available in `PATH`.
- Workspace should include your app and/or vendor component sources.

## Notes

- Vendor PHAR components are supported.
- Built-in skipped PHAR files: `DafDb.phar`, `DafGlobals.phar`.
- PHAR cache is rebuilt on extension activation.

## Release Notes

See [CHANGELOG.md](CHANGELOG.md).
