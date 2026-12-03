import { useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { Button, Field, Modal } from '@/components/ui'
import { type AppData, type GraphNode } from '@/model'
import { connectCommands, removeCommand } from './command-graph'

export interface CommandToolsProps {
  data: AppData
  update: (change: (data: AppData) => AppData) => void
  report: (message: string) => void
  onSelect: (id: string) => void
}

const kindLabels: Record<GraphNode['kind'], string> = {
  input: '输入', read: '读取', agent: '执行', review: '验证', output: '产物',
}

function CommandForm({ node, onSave, onClose }: {
  node: GraphNode
  onSave: (node: GraphNode) => void
  onClose: () => void
}) {
  const [title, setTitle] = useState(node.title)
  const [kind, setKind] = useState<GraphNode['kind']>(node.kind)
  const [detail, setDetail] = useState(node.detail)
  return (
    <Modal title="编辑命令节点" onClose={onClose}>
      <form onSubmit={event => {
        event.preventDefault()
        if (!title.trim()) return
        onSave({ id: node.id, title: title.trim(), kind, detail })
        onClose()
      }}>
        <Field label="节点名称"><input autoFocus required value={title} onChange={event => setTitle(event.target.value)} /></Field>
        <Field label="节点类型"><select value={kind} onChange={event => setKind(event.target.value as GraphNode['kind'])}>
          {Object.entries(kindLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></Field>
        <Field label="输入、输出与检查要求"><textarea rows={4} value={detail} onChange={event => setDetail(event.target.value)} /></Field>
        <div className="modal-actions"><Button onClick={onClose}>取消</Button><Button type="submit" variant="primary" disabled={!title.trim()}>保存节点</Button></div>
      </form>
    </Modal>
  )
}

export function CommandDetails({ data, update, report, onSelect, command }: CommandToolsProps & { command: GraphNode }) {
  const [editing, setEditing] = useState(false)
  const [predecessor, setPredecessor] = useState('')
  const incoming = data.graph.edges.filter(edge => edge.to === command.id)
  return (
    <div className="brain-command-details">
      <div className="row">
        <Button onClick={() => setEditing(true)}><Pencil size={13} />编辑节点</Button>
        <Button onClick={() => {
          update(current => ({ ...current, graph: removeCommand(current.graph, command.id) }))
          onSelect('')
        }}><Trash2 size={13} />删除节点</Button>
      </div>
      <h3>前置依赖</h3>
      {incoming.map(edge => <div className="brain-dependency" key={edge.from}>
        <button onClick={() => onSelect(edge.from)}>{data.graph.nodes.find(node => node.id === edge.from)?.title}</button>
        <button title="移除依赖" aria-label="移除依赖" onClick={() => update(current => ({
          ...current, graph: { ...current.graph, edges: current.graph.edges.filter(item => item.from !== edge.from || item.to !== edge.to) },
        }))}><Trash2 size={13} /></button>
      </div>)}
      {!incoming.length && <small>没有前置依赖</small>}
      <form onSubmit={event => {
        event.preventDefault()
        if (!predecessor) return
        try {
          update(current => ({ ...current, graph: connectCommands(current.graph, predecessor, command.id) }))
          setPredecessor('')
        } catch (error) { report(String(error)) }
      }}>
        <select aria-label="选择前置命令节点" value={predecessor} onChange={event => setPredecessor(event.target.value)}>
          <option value="">选择前置节点</option>
          {data.graph.nodes.filter(node => node.id !== command.id && !incoming.some(edge => edge.from === node.id)).map(node => <option key={node.id} value={node.id}>{node.title}</option>)}
        </select>
        <Button type="submit" disabled={!predecessor}><Plus size={13} />添加依赖</Button>
      </form>
      {editing && <CommandForm node={command} onClose={() => setEditing(false)} onSave={node => update(current => ({
        ...current, graph: { ...current.graph, nodes: current.graph.nodes.map(item => item.id === node.id ? node : item) },
      }))} />}
    </div>
  )
}
