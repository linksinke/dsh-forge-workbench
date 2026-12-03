/** 官网地址、图标和站点身份统一维护；网页登录独立于 API 模型设置。 */
export const aiSites = [
  { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/', icon: '/icons/deepseek.png' },
  { id: 'tongyi', name: '通义千问', url: 'https://www.qianwen.com/', icon: '/icons/tongyi.png' },
  { id: 'doubao', name: '豆包', url: 'https://www.doubao.com/chat/', icon: '/icons/doubao.png' },
  { id: 'kimi', name: 'Kimi', url: 'https://www.kimi.com/', icon: '/icons/kimi.png' },
  { id: 'chatglm', name: '智谱', url: 'https://chatglm.cn/', icon: '/icons/chatglm.png' },
] as const
export type AiSiteId = (typeof aiSites)[number]['id']
export const aiSite = (id: AiSiteId) => aiSites.find(site => site.id === id)!
export const aiSiteRefreshEvent = 'forge:refresh-ai-site'

