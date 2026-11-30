/**
 * Render the Customer launchers from the takeaway bag in Sharm Eats Design 13.
 * Splash and favicon use the existing wordmark. Run after installing landing's dependencies.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const customer = join(dirname(fileURLToPath(import.meta.url)), '..');
const landing = join(customer, '..', '..', 'landing');
const sharp = createRequire(join(landing, 'package.json'))('sharp');
const assets = join(customer, 'assets');
const storeAssets = join(customer, 'store-assets');
const bag = join(assets, 'delivery-objects', 'bag.png');
const tile = readFileSync(join(landing, 'public', 'brand', 'sharm-eats-tile.svg'));
const { android } = JSON.parse(readFileSync(join(customer, 'app.json'), 'utf8')).expo;
const ivory = android.adaptiveIcon.backgroundColor;
const transparent = { r: 0, g: 0, b: 0, alpha: 0 };

mkdirSync(storeAssets, { recursive: true });

async function launcher(artSize, background) {
  const padding = (1024 - artSize) / 2;
  return sharp(bag)
    .resize(artSize, artSize, { fit: 'contain', background })
    .extend({ top: padding, bottom: padding, left: padding, right: padding, background })
    .png()
    .toBuffer();
}

const opaqueIcon = await launcher(764, ivory);
await sharp(opaqueIcon).flatten({ background: ivory }).png().toFile(join(assets, 'icon.png'));
await sharp(opaqueIcon).resize(512).flatten({ background: ivory }).png().toFile(join(storeAssets, 'play-icon-512.png'));
// Adaptive launchers apply their own masks and motion. Keep the object inside the central safe area.
const adaptiveIcon = await launcher(532, transparent);
await sharp(adaptiveIcon).png().toFile(join(assets, 'adaptive-icon.png'));

for (const [name, size] of [['splash-icon.png', 512], ['favicon.png', 48]]) {
  await sharp(tile, { density: 512 }).resize(size, size).flatten({ background: '#100e12' }).png().toFile(join(assets, name));
}
