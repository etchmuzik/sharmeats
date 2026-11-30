/** Regenerate Customer app icons from the original stacked Sharm Eats wordmark. */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const customer = join(dirname(fileURLToPath(import.meta.url)), '..');
const landing = join(customer, '..', '..', 'landing');
const sharp = createRequire(join(landing, 'package.json'))('sharp');
const assets = join(customer, 'assets');
const storeAssets = join(customer, 'store-assets');
const { android } = JSON.parse(readFileSync(join(customer, 'app.json'), 'utf8')).expo;
const launcherBackground = android.adaptiveIcon.backgroundColor;
const originalBackground = '#100e12';
const tile = readFileSync(join(landing, 'public', 'brand', 'sharm-eats-tile.svg'), 'utf8');

// Keep both wordmark paths, their fills and their positions from the brand master.
const launcherTile = tile.replace(`fill="${originalBackground}"`, `fill="${launcherBackground}"`);
if (launcherTile === tile && launcherBackground !== originalBackground) {
  throw new Error('The wordmark tile background could not be found in the brand master');
}

async function render(svg, background, size, destination) {
  await sharp(Buffer.from(svg), { density: 512 })
    .resize(size, size)
    .flatten({ background })
    .png()
    .toFile(destination);
}

mkdirSync(assets, { recursive: true });
mkdirSync(storeAssets, { recursive: true });

await render(launcherTile, launcherBackground, 1024, join(assets, 'icon.png'));
await render(launcherTile, launcherBackground, 1024, join(assets, 'adaptive-icon.png'));
await render(launcherTile, launcherBackground, 512, join(storeAssets, 'play-icon-512.png'));
await render(tile, originalBackground, 512, join(assets, 'splash-icon.png'));
await render(tile, originalBackground, 48, join(assets, 'favicon.png'));
