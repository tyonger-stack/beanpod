const fs = require('node:fs');
const path = require('node:path');
const pe = require('pe-library');
const resedit = require('resedit');

module.exports = async context => {
  if (context.electronPlatformName !== 'win32') return;
  const executable = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const iconPath = path.join(context.packager.projectDir, 'client', 'assets', 'Beanpod.ico');
  const binary = pe.NtExecutable.from(fs.readFileSync(executable));
  const resources = pe.NtExecutableResource.from(binary);
  const groups = resources.entries.filter(entry => entry.type === 14);
  if (!groups.length) throw new Error('Windows executable has no icon resource');
  const icons = resedit.Data.IconFile.from(fs.readFileSync(iconPath)).icons.map(item => item.data);
  for (const group of groups) resedit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons);
  const version = context.packager.appInfo.version;
  const versionInfo = resedit.Resource.VersionInfo.fromEntries(resources.entries);
  if (!versionInfo.length) throw new Error('Windows executable has no version information');
  for (const info of versionInfo) {
    for (const language of info.getAllLanguagesForStringValues()) {
      info.setFileVersion(version, language.lang);
      info.setProductVersion(version, language.lang);
      info.setStringValues(language, {
        ProductName: '密盒助手', FileDescription: '密盒助手', CompanyName: 'Beanpod',
        InternalName: 'Beanpod', OriginalFilename: 'Beanpod.exe',
        FileVersion: version, ProductVersion: version
      });
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(binary);
  fs.writeFileSync(executable, Buffer.from(binary.generate()));
};
