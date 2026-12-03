/**
 * 关闭主窗口确认：最小化到托盘或退出，可选记住选择。
 */

import { Minimize2, Power } from 'lucide-react'
import { Button, Modal } from '@/components/ui'

/**
 * 关闭窗口确认提示。
 */
interface Props {
  open: boolean
  remember: boolean
  onRememberChange: (value: boolean) => void
  onTray: () => void
  onQuit: () => void
  onCancel: () => void
}

export function ClosePrompt({
  open,
  remember,
  onRememberChange,
  onTray,
  onQuit,
  onCancel,
}: Props) {
  if (!open) return null

  return (
    <Modal title="关闭 DSH Forge" onClose={onCancel}>
      <p className="muted close-prompt-text">
        选择关闭窗口后的行为。若勾选记住，下次点击关闭将直接执行，不再询问。
      </p>
      <label className="close-prompt-remember">
        <input
          type="checkbox"
          checked={remember}
          onChange={(event) => onRememberChange(event.target.checked)}
        />
        <span>记住我的选择，下次不再提醒</span>
      </label>
      <div className="modal-actions close-prompt-actions">
        <Button onClick={onCancel}>取消</Button>
        <Button onClick={onTray}>
          <Minimize2 size={15} />
          最小化到托盘
        </Button>
        <Button variant="primary" onClick={onQuit}>
          <Power size={15} />
          退出程序
        </Button>
      </div>
    </Modal>
  )
}
