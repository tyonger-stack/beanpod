import { translations } from './localizations.mjs';
export function resolveLanguage(preference = 'system', locale = 'zh-CN') {return preference === 'en' || preference === 'system' && !locale.toLowerCase().startsWith('zh') ? 'en' : 'zh-Hans';}
export function translateUI(text, preference, locale) {
  if(typeof text !== 'string' || resolveLanguage(preference,locale) !== 'en')return text;
  if(translations[text])return translations[text];
  if(/^彻底删除「(.+)」？$/.test(text))return text.replace(/^彻底删除「(.+)」？$/,'Permanently delete "$1"?');
  if(/^彻底删除 (\d+) 条资料？$/.test(text))return text.replace(/^彻底删除 (\d+) 条资料？$/,'Permanently delete $1 items?');
  return text;
}
export function localizeDialog(options, preference, locale) {
  if(!options || typeof options !== 'object')return options;
  const result={...options};
  for(const key of ['title','message','detail','buttonLabel','checkboxLabel'])if(key in result)result[key]=translateUI(result[key],preference,locale);
  if(result.buttons)result.buttons=result.buttons.map(text=>translateUI(text,preference,locale));
  if(result.filters)result.filters=result.filters.map(filter=>({...filter,name:translateUI(filter.name,preference,locale)}));
  return result;
}
