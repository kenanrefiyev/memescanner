import { writeFileSync } from 'node:fs';
import pngToIco from 'png-to-ico';
import sharp from 'sharp';

/** Renders the cat from renderer/components/art.tsx into build/icon.png and a multi-size build/icon.ico. */
const svg = (size, stroke, glow) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="${size}" height="${size}" fill="none">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="128" y2="128" gradientUnits="userSpaceOnUse"><stop stop-color="#1b1848"/><stop offset="1" stop-color="#090b16"/></linearGradient>
    <linearGradient id="l" x1="12" y1="8" x2="84" y2="90" gradientUnits="userSpaceOnUse"><stop stop-color="#b9a9ff"/><stop offset="1" stop-color="#5f5cff"/></linearGradient>
    <filter id="b" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="4"/></filter>
  </defs>
  <rect x="2" y="2" width="124" height="124" rx="28" fill="url(#bg)" stroke="#4a40a8" stroke-width="2"/>
  ${[...(glow ? ['filter="url(#b)" opacity=".8"'] : []), ''].map((attr) => `
  <g ${attr} transform="translate(13 15) scale(1.06)" stroke="url(#l)" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">
    <path fill="#5c4eff" fill-opacity=".18" d="M18 12c-3 13-4 22-3 32-4 8-5 16-2 24 6 10 20 18 35 20 15-2 29-10 35-20 3-8 2-16-2-24 1-10 0-19-3-32-9 4-16 10-21 18a44 44 0 0 0-18 0C34 22 27 16 18 12Z"/>
    <path d="M28 53c5 0 9 2 12 6M68 53c-5 0-9 2-12 6"/><path d="M44 70h8l-4 4z" fill="#b9a9ff"/>
  </g>`).join('')}
</svg>`;

const png = (size) => sharp(Buffer.from(svg(size, size <= 32 ? 7 : 4.4, size > 32)), { density: 72 }).resize(size, size).png().toBuffer();

writeFileSync('build/icon.png', await png(512));
writeFileSync('build/icon.ico', await pngToIco(await Promise.all([16, 24, 32, 48, 64, 128, 256].map(png))));
console.log('icons written');
