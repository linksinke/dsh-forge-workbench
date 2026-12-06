import type { ComponentProps } from 'react'
import { ChatPage } from './Chat'
import { ChatWorkspaceBar, useChatWorkspace } from './ChatWorkspaceBar'
import './engine-chat.css'

/** The compact React conversation gets the same directory contract as native conversation panes. */
export function ScopedQuickChat(props: ComponentProps<typeof ChatPage>) {
  const sourceSession = props.initialSessionId || ''
  const workspace = useChatWorkspace('brain-quick', sourceSession)
  const effectiveSession = workspace.binding?.status === 'verified' ? workspace.binding.sessionId : sourceSession
  return <div className="scoped-quick-chat">
    <ChatWorkspaceBar scope="brain-quick" sourceSession={sourceSession} effectiveSession={effectiveSession} connected={props.engine.status === 'running' && props.engine.connected !== false} workspace={workspace}/>
    <ChatPage {...props} initialSessionId={effectiveSession} onSessionChange={workspace.binding ? undefined : props.onSessionChange}/>
  </div>
}
