import { useEffect, useState } from 'react'
import { emptyDesign, type DesignNotes, type Work } from './creative-service'

/** Explicitly saved design notes; a recovery copy preserves edits when switching works. */
export function DesignPanel({ work, busy, onSave }: { work: Work; busy: boolean; onSave: (design: DesignNotes) => Promise<unknown> }) {
  const key = `forge-creative-design:${work.workspace}:${work.id}`
  const [draft, setDraft] = useState<DesignNotes>(() => {
    try { const saved = JSON.parse(localStorage.getItem(key) || 'null'); if (saved?.draft && Array.isArray(saved.draft.references)) return saved.draft } catch { /* keep disk notes */ }
    return structuredClone(work.design || emptyDesign())
  })
  const [saving, setSaving] = useState(false), [error, setError] = useState('')
  const dirty = JSON.stringify(draft) !== JSON.stringify(work.design || emptyDesign())
  useEffect(() => { try { if (dirty) localStorage.setItem(key, JSON.stringify({ draft })); else localStorage.removeItem(key) } catch { setError('本地恢复副本空间不足，请立即保存设计说明。') } }, [draft, key, dirty])
  const update = (patch: Partial<DesignNotes>) => setDraft(value => ({ ...value, ...patch }))
  return <form className="creative-design" onSubmit={event => {
    event.preventDefault(); if (saving || busy) return
    setSaving(true); setError('')
    void onSave(draft).catch(reason => setError(String(reason))).finally(() => setSaving(false))
  }}>
    <p className="creative-note">设计说明和参考方法随版本保存，也可带入作品对话。来源与观察由你记录，程序不把它当作已验证结论。</p>
    <label>作品目标<textarea maxLength={2000} value={draft.intent} onChange={e => update({ intent: e.target.value })} placeholder="解决什么问题，为谁设计，如何验收" /></label>
    <label>设计理念<textarea maxLength={4000} value={draft.rationale} onChange={e => update({ rationale: e.target.value })} placeholder="构图、结构、材质、风格与取舍" /></label>
    <label>本轮修改原因<textarea maxLength={1000} value={draft.revisionNote} onChange={e => update({ revisionNote: e.target.value })} placeholder="这版为何修改，改进点与待验证点" /></label>
    <div className="creative-reference-title"><strong>设计师参考与方法学习</strong><button type="button" disabled={draft.references.length >= 12} onClick={() => update({ references: [...draft.references, { designer: '', source: '', lesson: '', application: '' }] })}>添加参考</button></div>
    {draft.references.map((reference, index) => <fieldset key={index}><legend>参考 {index + 1} · 待核验</legend>
      {(['designer', 'source', 'lesson', 'application'] as const).map(field => <label key={field}>{({ designer: '设计师 / 作品名称', source: '来源网址或文件路径', lesson: '观察到的设计方法', application: '在当前作品中的应用' })[field]}<textarea rows={field === 'lesson' || field === 'application' ? 3 : 1} maxLength={field === 'designer' ? 200 : field === 'source' ? 1000 : 2000} value={reference[field]} onChange={e => update({ references: draft.references.map((r, i) => i === index ? { ...r, [field]: e.target.value } : r) })} /></label>)}
      <button type="button" onClick={() => update({ references: draft.references.filter((_, i) => i !== index) })}>移除此参考</button>
    </fieldset>)}
    {error && <p className="creative-error" role="alert">{error}。本地说明草稿已保留。</p>}
    <button type="submit" disabled={busy || saving || !dirty}>{saving ? '正在保存说明' : dirty ? '保存设计说明' : '说明已保存'}</button>
    {dirty && <button type="button" disabled={busy || saving} onClick={() => setDraft(structuredClone(work.design || emptyDesign()))}>恢复已保存说明</button>}
    <small role="status">{dirty ? '说明尚未保存；保存后再记录版本。切换作品时保留本地草稿。' : '下一次记录版本将包含这些说明与参考。'}</small>
  </form>
}
