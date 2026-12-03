import { topologicalOrder, type AppData, type Graph, type Task } from '../../model/index.ts'

export function connectCommands(graph: Graph, from: string, to: string): Graph {
  if (graph.edges.some(edge => edge.from === from && edge.to === to)) {
    throw new Error('这条依赖已存在')
  }
  const candidate = { ...graph, edges: [...graph.edges, { from, to }] }
  topologicalOrder(candidate)
  return candidate
}

export function removeCommand(graph: Graph, id: string): Graph {
  return {
    nodes: graph.nodes.filter(node => node.id !== id),
    edges: graph.edges.filter(edge => edge.from !== id && edge.to !== id),
  }
}

export function commandTasks(data: AppData, timestamp: string, createId: () => string): Task[] {
  return topologicalOrder(data.graph)
    .filter(node => !data.tasks.some(task => task.sceneId === data.sceneId && (
      task.commandId === node.id || (!task.commandId && task.detail.startsWith('[命令图') && task.title === node.title)
    )))
    .map(node => ({
      id: createId(), commandId: node.id, title: node.title,
      detail: `[指令台]\n${node.detail}`,
      sceneId: data.sceneId, status: 'todo', priority: 'normal', createdAt: timestamp, updatedAt: timestamp,
    }))
}
