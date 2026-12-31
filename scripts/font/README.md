# Font Append-Only Patching

FontForge font source and scripts to append new icon glyphs without full re-export side effects (glyph ID reordering etc)

## Adding a new glyph

1. Add glyph in unused PUA codepoint `scripts/font/gravit-designer.sfd`
2. Export a temporary TrueType font (eg `scripts/font/export.ttf`)
3. Run append-only patch:
   ```sh
   make font-append
   ```
4. Refresh test fixtures:
   ```sh
   make font-sync
   ```
5. Verify font test suite:
   ```sh
   make font-test
   ```
6. Manual: add a CSS class in `public/designer.browser.light.css` and `public/designer.browser.dark.css` with new font code
