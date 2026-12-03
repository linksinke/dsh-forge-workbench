import type { AppData, Scene } from '../../model/index.ts'

export interface MissionRoute {
  mode: string
  scene: Scene
}

const sceneForMode: Record<string, string> = {
  learning: 'learning',
  exploration: 'learning',
  creation: 'writing',
  debug: 'development'
}

export function routeMission(
  data: AppData,
  goal: string,
  requestedMode: string
): MissionRoute {
  let mode = requestedMode
  if (requestedMode === 'auto') {
    if (/前沿探索|技术雷达|探索新技术|研究新方向/.test(goal)) mode = 'exploration'
    else if (/调试|报错|修复|bug\b|debug\b|测试失败|编译失败/i.test(goal))
      mode = 'debug'
    else if (
      /bilibili\.com|b23\.tv|BV[0-9a-z]{10}|视频|课程|字幕|学习|研究资料/i.test(
        goal
      )
    )
      mode = 'learning'
    else if (/复盘|回顾|总结经验|改进策略/.test(goal)) mode = 'review'
    else if (/整理文件|文件整理|清理目录|重复文件|归档文件/.test(goal))
      mode = 'organize'
    else if (/写一份|撰写|编写文档|方案|报告|文章|提纲/.test(goal))
      mode = 'creation'
  }
  const current =
    data.scenes.find((scene) => scene.id === data.sceneId) || data.scenes[0]
  const scene =
    data.scenes.find((item) => item.id === sceneForMode[mode]) || current
  return { mode, scene }
}
