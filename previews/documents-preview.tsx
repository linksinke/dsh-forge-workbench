// 独立内存夹具，不调用工作台仓库或保存个人数据。
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DocumentsPage } from '../src/features/documents/Documents'
import { initialData } from '../src/model/index'
import '../src/styles/global.css'

const initial = initialData('D:\\布局预览')
initial.documents = [{ id: 'layout-preview', title: '文档布局预览', body: '# 写作工作区\n\n这是用于界面检查的虚构文档，不保存到工作台。\n\n- 左侧管理文档\n- 中间编辑正文\n- 右侧同步预览', sceneId: 'daily', updatedAt: '2026-12-02T00:00:00Z' }]
function Preview() {
  const [data, setData] = useState(initial)
  const [notice, setNotice] = useState('')
  return <div style={{ height: '100vh' }}><DocumentsPage data={data} update={change => setData(change)} report={setNotice} workspaceDir="D:\\布局预览" />{notice && <div role="status" className="toast">{notice}</div>}</div>
}
createRoot(document.getElementById('root')!).render(<Preview />)
