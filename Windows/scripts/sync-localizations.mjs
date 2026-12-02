import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..');
const catalog=JSON.parse(await readFile(path.join(root,'App/Localizable.xcstrings'),'utf8'));
const translations=Object.fromEntries(Object.entries(catalog.strings).flatMap(([key,value])=>{const translated=value.localizations?.en?.stringUnit?.value;return translated?[[key,translated]]:[];}));
Object.assign(translations,JSON.parse(await readFile(path.join(root,'Windows/client/i18n-extra.json'),'utf8')));
await writeFile(path.join(root,'Windows/client/localizations.mjs'),`export const translations = ${JSON.stringify(translations,null,2)};\n`);
console.log(`Generated ${Object.keys(translations).length} English UI strings from native catalog and Electron additions`);
