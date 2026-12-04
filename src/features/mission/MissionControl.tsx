/**
 * 家。
 * 默认保留目标输入；列表、关注和交付收入进阶视图。
 */

import { useState, type ReactNode } from 'react'
import {
  ArrowRight,
  ArrowUp,
  BookOpen,
  CheckCheck,
  ChevronDown,
  FileText,
  FolderOpen,
  GitBranch,
  Layers3,
  LoaderCircle,
  Sparkles,
  Target,
} from 'lucide-react'
import type { AppData, EngineStatus, Mission, Page } from '@/model'
import type { ImportedFile } from './WorkspaceFiles'
import { modes, missionLabels, type useOrchestrator } from './orchestrator'
import { routeMission } from './mission-routing'
import './mission-control.css'
import './command-center.css'
import { programDirectory } from './program-workspace'

interface Props {
  data: AppData
  engine: EngineStatus
  control: ReturnType<typeof useOrchestrator>
  report: (text: string) => void
  go: (page: Page, entityId?: string) => void
  openSession: (id: string) => void
  onImport: (file: ImportedFile, sceneId: string) => void
}

/** 进阶列表视图；协作全景改为跳转指令台，不再嵌入默认首页。 */
type AdvancedView = 'missions' | 'deliveries' | 'attention'

const advancedViews: { id: AdvancedView; title: string }[] = [
  { id: 'missions', title: '目标进展' },
  { id: 'attention', title: '需要关注' },
  { id: 'deliveries', title: '成果交付' },
]

const needsAttention = new Set(['input', 'error', 'recovering'])

export function MissionControl({
  data,
  control,
  report,
  go,
}: Props) {
  const [goal, setGoal] = useState('')
  const [mode, setMode] = useState('auto')
  /** false = 默认去噪态；true = 展开目标列表等进阶面板 */
  const [advanced, setAdvanced] = useState(false)
  const [view, setView] = useState<AdvancedView>('missions')

  const mission =
    data.missions.find((item) => item.id === control.selected) || data.missions[0]
  const route = routeMission(data, goal, mode)
  const attention = data.missions.filter((item) => needsAttention.has(item.status))
  const verification = data.missions.filter((item) => item.status === 'verify')
  const selectMission = (item: Mission) => {
    control.select(item.id)
  }
  const submit = async () => {
    if (!goal.trim() || control.busy) return
    try {
      await control.launch(goal, mode)
      setGoal('')
    } catch (error) {
      report(String(error))
    }
  }
  const examples = [
    {
      title: '把视频变成知识',
      icon: <BookOpen size={15} />,
      text: '学习这个视频，取得可用字幕，保存带时间来源的笔记与实践清单。\n视频地址 '
    },
    {
      title: '从想法到可交付方案',
      icon: <FileText size={15} />,
      text: '把下面的想法写成可实施方案，查证资料，绘制流程并保存文档。\n我的想法 '
    },
    {
      title: '定位问题并验证修复',
      icon: <GitBranch size={15} />,
      text: '复现并修复下面的问题，运行必要测试，保存验证证据。\n程序目录与问题 '
    }
  ]
  const recentDocuments = [...data.documents]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 8)

  return (
    <div className="mission-desktop command-center">
      <section className="intelligence-stage">
        <form
          className="intent-composer command-intent"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="intent-context">
            <span>
              <Sparkles size={14} />
              交给 Forge 推进
            </span>
            <span>
              {mode === 'auto' ? '根据目标匹配工作方式' : '使用指定工作方式'}
            </span>
          </div>
          <textarea
            aria-label="工作目标"
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                void submit()
              }
            }}
            placeholder="说出你想得到的结果。视频、文档、项目或一个尚未成形的想法，都可以从这里开始。"
            rows={2}
          />
          <footer>
            <div className="intent-mode">
              <select
                aria-label="工作模式"
                value={mode}
                onChange={(event) => setMode(event.target.value)}
              >
                {modes.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.id === 'auto' ? '自动匹配场景' : item.title}
                  </option>
                ))}
              </select>
              <ChevronDown size={12} />
            </div>
            <span className="command-route" title={programDirectory(data)}>
              <FolderOpen size={12} />
              {route.scene.title}
              {goal.trim() && route.mode !== 'auto' && (
                <small>
                  · {modes.find((item) => item.id === route.mode)?.title}
                </small>
              )}
            </span>
            <button
              className="command-send"
              type="submit"
              disabled={!goal.trim() || control.busy}
            >
              {control.busy ? (
                <LoaderCircle size={16} className="spin" />
              ) : (
                <ArrowUp size={17} />
              )}
              <span>{control.busy ? '准备执行' : '开始推进'}</span>
            </button>
          </footer>
        </form>
        {/* 无目标时给示例；有目标时用一条入口打开进阶列表，不再叠指标卡与底部条。 */}
        {!data.missions.length && (
          <div className="command-starts">
            {examples.map((example) => (
              <button
                key={example.title}
                type="button"
                onClick={() => {
                  setMode('auto')
                  setGoal(example.text)
                }}
              >
                {example.icon}
                <span>{example.title}</span>
                <ArrowUp size={13} />
              </button>
            ))}
          </div>
        )}

        {data.missions.length > 0 && !advanced && (
          <div className="command-focus-bar">
            <button type="button" onClick={() => setAdvanced(true)}>
              <Layers3 size={14} />
              查看全部目标（{data.missions.length}）
            </button>
            {verification.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAdvanced(true)
                  setView('deliveries')
                }}
              >
                <CheckCheck size={14} />
                {verification.length} 项待核验
              </button>
            )}
          </div>
        )}

        {advanced && (
          <section className="command-workspace">
            <header className="command-tabs">
              <div role="tablist" aria-label="指令台进阶视图">
                {advancedViews.map((item) => (
                  <button
                    role="tab"
                    aria-selected={view === item.id}
                    className={view === item.id ? 'active' : ''}
                    key={item.id}
                    type="button"
                    onClick={() => setView(item.id)}
                  >
                    {item.title}
                    {item.id === 'attention' && attention.length > 0 && (
                      <em>{attention.length}</em>
                    )}
                  </button>
                ))}
              </div>
              <button
                className="command-space-link"
                type="button"
                onClick={() => setAdvanced(false)}
              >
                收起进阶
              </button>
            </header>

            <div className={`command-view command-view-${view}`}>
              {view === 'missions' && (
                <div className="command-list">
                  {data.missions.length ? (
                    data.missions.map((item) => (
                      <MissionRow
                        key={item.id}
                        mission={item}
                        selected={item.id === mission?.id}
                        onSelect={() => selectMission(item)}
                      />
                    ))
                  ) : (
                    <EmptyState
                      icon={<Target size={30} />}
                      title="目标会在这里持续推进"
                      text="从上方描述想得到的结果，执行会绑定自己的会话、目录与记录。"
                    />
                  )}
                </div>
              )}

              {view === 'attention' && (
                <div className="command-list">
                  {attention.length ? (
                    attention.map((item) => (
                      <MissionRow
                        key={item.id}
                        mission={item}
                        selected={item.id === mission?.id}
                        onSelect={() => selectMission(item)}
                      />
                    ))
                  ) : (
                    <EmptyState
                      icon={<CheckCheck size={30} />}
                      title="目前没有记录到阻塞"
                      text="需要输入、执行失败与待恢复的目标会集中显示在这里。"
                    />
                  )}
                </div>
              )}

              {view === 'deliveries' && (
                <div className="command-deliveries">
                  {verification.map((item) => (
                    <button
                      className="delivery-pending"
                      key={item.id}
                      type="button"
                      onClick={() => selectMission(item)}
                    >
                      <CheckCheck size={17} />
                      <div>
                        <strong>{item.title}</strong>
                        <small>回合已结束，打开执行现场核对成果</small>
                      </div>
                      <ArrowRight size={15} />
                    </button>
                  ))}
                  {recentDocuments.map((item) => (
                    <button
                      className="delivery-document"
                      key={item.id}
                      type="button"
                      onClick={() => go('documents', item.id)}
                    >
                      <FileText size={19} />
                      <div>
                        <strong>{item.title}</strong>
                        <small>
                          {data.scenes.find(
                            (candidate) => candidate.id === item.sceneId,
                          )?.title || '文档工坊'}{' '}
                          · {item.exportedPath ? '已关联实际文件' : '工作台文档'}
                        </small>
                      </div>
                      <ArrowRight size={15} />
                    </button>
                  ))}
                  {!verification.length && !recentDocuments.length && (
                    <EmptyState
                      icon={<FileText size={30} />}
                      title="让每次工作留下成果"
                      text="这里汇集已保存文档与执行结束后需要核对的目标。"
                    />
                  )}
                </div>
              )}
            </div>
          </section>
        )}
      </section>

    </div>
  )
}

function EmptyState({
  icon,
  title,
  text
}: {
  icon: ReactNode
  title: string
  text: string
}) {
  return (
    <div className="command-empty">
      {icon}
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  )
}

function MissionRow({
  mission,
  selected,
  onSelect
}: {
  mission: Mission
  selected: boolean
  onSelect: () => void
}) {
  return (
    <button
      className={`mission-row ${selected ? 'selected' : ''}`}
      onClick={onSelect}
    >
      <span className={`mission-dot ${mission.status}`} />
      <div>
        <strong>{mission.title}</strong>
        <small>{mission.directory}</small>
      </div>
      <span>{missionLabels[mission.status]}</span>
      <ArrowRight size={14} />
    </button>
  )
}
