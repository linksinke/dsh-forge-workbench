/**
 * 场景切换器，用于在顶部导航栏中快速切换当前工作场景。
 */

import { useEffect, useId, useRef } from 'react'
import { Check, ChevronDown, Layers3, Plus } from 'lucide-react'
import type { Scene } from '@/model'

interface SceneSwitcherProps {
  scenes: Scene[]
  scene: Scene
  open: boolean
  onToggle: () => void
  onClose: () => void
  onSelect: (sceneId: string) => void
  onCreate: () => void
}

export function SceneSwitcher({ scenes, scene, open, onToggle, onClose, onSelect, onCreate }: SceneSwitcherProps) {
  const container = useRef<HTMLDivElement>(null)
  const listId = useId()

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [open, onClose])

  return (
    <div className="header-scene-switch" ref={container}>
      <button
        className="header-scene-trigger"
        onClick={onToggle}
        title={`切换场景 · ${scene.title}`}
        aria-label={`当前场景 ${scene.title}`}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
      >
        <Layers3 size={17} style={{ color: scene.color }} />
        <span>{scene.title}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="header-scene-list" id={listId} role="group" aria-label="工作场景">
          {scenes.map(item => (
            <button
              key={item.id}
              className={item.id === scene.id ? 'selected' : ''}
              title={item.directory}
              aria-pressed={item.id === scene.id}
              onClick={() => {
                onSelect(item.id)
                onClose()
              }}
            >
              <i style={{ background: item.color }} />
              <span>{item.title}</span>
              {item.id === scene.id && <Check size={14} />}
            </button>
          ))}
          <button className="header-scene-create" onClick={() => {
            onClose()
            onCreate()
          }}>
            <Plus size={14} />
            <span>新建场景</span>
          </button>
        </div>
      )}
    </div>
  )
}
