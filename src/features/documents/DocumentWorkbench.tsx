import { useContext, useRef, useState, type ComponentProps, type CSSProperties } from 'react'
import { EngineChat, EngineUiBlockedContext } from '../chat/EngineChat'
import { PaneDivider } from '../mission/PaneDivider'
import { usePaneSize } from '../mission/useBrainLayout'
import { paneExtent } from '../mission/brain-layout'
import type { EngineStatus } from '../../model'
import { DocumentsPage } from './Documents'

/** Editor, graphics and versions share one document; the conversation keeps its own workspace. */
export function DocumentWorkbench(props: ComponentProps<typeof DocumentsPage> & { engine: EngineStatus }) {
  const root = useRef<HTMLDivElement>(null), size = usePaneSize(root)
  const [width, setWidth] = useState<number | null>(null), [resizing, setResizing] = useState(false)
  const blocked = useContext(EngineUiBlockedContext), split = paneExtent(width, size.width, 9, 330, 450, .34)
  return <EngineUiBlockedContext.Provider value={blocked || resizing}>
    <div className="document-workbench" ref={root} style={{ '--document-chat-width': `${split.value}px` } as CSSProperties}>
      <section className="document-workbench-editor"><DocumentsPage {...props}/></section>
      <PaneDivider orientation="vertical" label="文档与对话宽度" value={split.value} min={split.min} max={split.max} direction={-1} onChange={setWidth} onActiveChange={setResizing}/>
      <aside className="document-workbench-chat"><header><strong>文档助理</strong><span>处理图文、讨论修改与版本演进</span></header><EngineChat scope="documents" engine={props.engine}/></aside>
    </div>
  </EngineUiBlockedContext.Provider>
}
