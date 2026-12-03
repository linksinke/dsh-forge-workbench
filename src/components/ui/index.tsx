/**
 * 跨页面复用的轻量 UI 原语。
 * 样式依赖 styles/global.css 中的 .button / .modal / .field 等类名。
 */

import type { ReactNode } from 'react'
import { ArrowUpRight, FolderOpen, Plus, X } from 'lucide-react'
import { call } from '@/lib/native'

type ButtonVariant = 'default' | 'primary' | 'ghost' | 'danger'

interface ButtonProps {
  children: ReactNode
  onClick?: () => void
  variant?: ButtonVariant
  disabled?: boolean
  title?: string
  type?: 'button' | 'submit'
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  title,
  type = 'button',
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`button ${variant}`}
      disabled={disabled}
      onClick={onClick}
      title={title}
    >
      {children}
    </button>
  )
}

interface EmptyProps {
  icon: ReactNode
  title: string
  text: string
  action?: ReactNode
}

/** 列表或面板为空时的统一占位。 */
export function Empty({ icon, title, text, action }: EmptyProps) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  )
}

interface ModalProps {
  title: string
  children: ReactNode
  onClose: () => void
}

/** 点击遮罩空白处关闭；内容区点击不会冒泡关闭。 */
export function Modal({ title, children, onClose }: ModalProps) {
  return (
    <div
      className="modal-shade"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭">
            <X size={20} />
          </button>
        </header>
        {children}
      </section>
    </div>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  )
}

interface SectionHeadingProps {
  eyebrow?: string
  title: string
  text?: string
  action?: ReactNode
}

export function SectionHeading({ eyebrow, title, text, action }: SectionHeadingProps) {
  return (
    <div className="section-heading">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {text && <p>{text}</p>}
      </div>
      {action}
    </div>
  )
}

export function AddButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <Button variant="primary" onClick={onClick}>
      <Plus size={16} />
      {children}
    </Button>
  )
}

/** 通过原生 open_path 打开目录；失败时回写到页面通知。 */
export function OpenFolder({ path, report }: { path: string; report: (message: string) => void }) {
  return (
    <Button
      variant="ghost"
      onClick={() => {
        void call('open_path', { path }).catch((error) => report(String(error)))
      }}
    >
      <FolderOpen size={16} />
      打开目录
      <ArrowUpRight size={13} />
    </Button>
  )
}

export function dateLabel(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间待核对'
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}
