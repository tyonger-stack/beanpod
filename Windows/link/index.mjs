export function validateLink(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\s\\\x00-\x1f\x7f]/.test(value)) throw new Error('需要有效的网页链接。');
  const url=new URL(value);
  if (!['http:','https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('只支持不含登录凭据的 HTTP(S) 链接。');
  return url.href;
}
const sharePlatforms = {
  '抖音':['douyin.com','iesdouyin.com'], TikTok:['tiktok.com'], '小红书':['xiaohongshu.com','xhslink.com'],
  'B 站':['bilibili.com','b23.tv'], YouTube:['youtube.com','youtu.be'], X:['twitter.com','x.com','t.co'],
  Instagram:['instagram.com'], '快手':['kuaishou.com','chenzhongtech.com'], '视频号':['weixin.qq.com'],
  '微博':['weibo.com','weibo.cn'], '喜马拉雅':['ximalaya.com'], '小宇宙':['xiaoyuzhoufm.com'],
  'Apple 播客':['podcasts.apple.com'], Vimeo:['vimeo.com']
};
export function sharedLinks(text) {
  if(typeof text!=='string'||text.length>8192)return [];
  const links=new Map();
  for(const match of text.match(/https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/gi)||[]){
    try{
      const href=validateLink(match.replace(/[.,;!?)\]'"]+$/g,'')),host=new URL(href).hostname;
      const platform=Object.keys(sharePlatforms).find(name=>sharePlatforms[name].some(domain=>host===domain||host.endsWith('.'+domain)));
      links.set(href,{url:href,platform});
    }catch{}
  }
  return [...links.values()];
}
