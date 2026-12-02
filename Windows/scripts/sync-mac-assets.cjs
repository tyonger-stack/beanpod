const fs = require('node:fs');
const path = require('node:path');

const project = path.resolve(__dirname, '..', '..');
const assets = path.join(project, 'Windows', 'client', 'assets');
const source = path.join(project, 'App', 'Assets.xcassets', 'AppIcon.appiconset');
const sizes = [16, 32, 64, 128, 256];
const frames = sizes.map(size => {
  const bytes = fs.readFileSync(path.join(source, `icon_${size}.png`));
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(16) !== size || bytes.readUInt32BE(20) !== size) throw new Error(`Invalid canonical ${size}px icon`);
  return bytes;
});
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
frames.forEach((frame, index) => {
  const entry = 6 + index * 16;
  header[entry] = header[entry + 1] = sizes[index] === 256 ? 0 : sizes[index];
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(frame.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += frame.length;
});
fs.mkdirSync(assets, {recursive: true});
fs.writeFileSync(path.join(assets, 'Beanpod.ico'), Buffer.concat([header, ...frames]));
fs.copyFileSync(path.join(source, 'icon_512.png'), path.join(assets, 'AppIcon.png'));
fs.copyFileSync(path.join(project, 'Shared', 'Assets.xcassets', 'MiBox.imageset', 'MiBox.png'), path.join(assets, 'MiBox.png'));
console.log(`Synchronized original Mac icon PNG frames (${sizes.join(', ')}px) and MiBox.png into client/assets.`);
