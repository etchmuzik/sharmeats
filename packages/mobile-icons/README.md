# Sharm Eats mobile icons

The Customer, Driver and Restaurant apps use the same rounded shapes and the same
selection rules. Each app imports only the photographic illustrations it needs.

- Use a semantic icon name and the active theme color. Keep small inline
  controls on `appearance="symbol"`. Set `active` for filled selections.
- Customer tabs use 24-point miniatures. The selected pill and label carry the
  active state, and the badge stays separate from the artwork.
- Use `appearance="artwork"` for food, delivery and rewards illustrations. Auto
  mode uses artwork at 30 points and above when the app has a matching photo.
  The shared component never tints photographs.
- Supply an accessibility label for standalone images. A button or adjacent text
  should own the label when an icon is decorative.
- Customer food chips use a 44-point photo in a 56-point circle. The All filter
  keeps a 24-point grid. Preserve merchant photographs when available.

## Updating the shapes

Edit the SVG fragments in `paths.json` on a 24-unit grid. The generator produces
128-pixel transparent masks and explicit Metro imports. Identical shapes share
one file. The PNGs are checked in so a mobile build requires no graphics tools
or new native dependency.

With sharp 0.34.5 available from the landing workspace, run from the repo root

```sh
NODE_PATH="$PWD/landing/node_modules" node packages/mobile-icons/generate.cjs
```

Review changed masks and remove any retired files. Run each app's typecheck,
tests and Expo exports for iOS and Android. Each app watches this folder in its
Metro configuration.
