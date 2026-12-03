# Read-only UI Automation. No clicks, focus changes, message opening, clipboard, or sending.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$config = [Console]::In.ReadToEnd() | ConvertFrom-Json
$sampled = [DateTimeOffset]::UtcNow.ToString('o')
$isQq = $config.channel -eq 'qq'
$channel = if ($isQq) { 'qq' } else { 'wechat' }
$processNames = if ($isQq) { @('QQ','TIM') } else { @('Weixin','WeChat') }
$appIdentity = if ($isQq) { '^(?i)(?:Tencent\.)?(?:QQ|TIM)(?:[._!\-]|$)' } else { '^(?i)(?:Tencent\.)?(?:WeChat|Weixin)(?:[._!\-]|$)' }
$appDisplayName = if ($isQq) { '^(QQ|TIM|\u817e\u8bafQQ|\u817e\u8bafTIM)$' } else { '^(\u5fae\u4fe1|WeChat|Weixin)$' }
function Finish($state, $reason, $items = @(), $session = '', $version = '', $partial = $false, $source = 'uia') {
    $value = @{channel=$channel;state=$state;reason=$reason;sourceSession=$session;version=$version;sampledAt=$sampled;partial=$partial;source=$source;items=@($items)}
    [Console]::Out.Write(($value | ConvertTo-Json -Depth 6 -Compress))
    exit 0
}
function Normalize-Name([string]$name) { $name.Normalize([Text.NormalizationForm]::FormKC).Trim() }
$allowed = [Collections.Hashtable]::new([StringComparer]::Ordinal)
foreach ($rule in @($config.rules)) { $key = Normalize-Name $rule.name; if ($allowed.ContainsKey($key)) { $allowed[$key] = $null } else { $allowed[$key] = $rule } }
$isolated = [Collections.Hashtable]::new([StringComparer]::Ordinal)
foreach ($rule in @($config.isolated)) { $isolated[(Normalize-Name $rule.name)] = $true }

# Check the existing OS access only. Never request new notification permissions here.
function Try-Notifications($session, $version) {
    try {
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        $listener = [Windows.UI.Notifications.Management.UserNotificationListener,Windows.UI.Notifications,ContentType=WindowsRuntime]::Current
        if ($listener.GetAccessStatus().ToString() -ne 'Allowed') { return }
        $null = [Windows.UI.Notifications.UserNotification,Windows.UI.Notifications,ContentType=WindowsRuntime]
        $kind = [Windows.UI.Notifications.NotificationKinds,Windows.UI.Notifications,ContentType=WindowsRuntime]::Toast
        $operation = $listener.GetNotificationsAsync($kind)
        $method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
        $task = $method.MakeGenericMethod([System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]).Invoke($null,@($operation))
        if (!$task.Wait(4000)) { return }
        # Filter app identity before inspecting any notification body.
        $notices = @($task.Result | Where-Object { $_.AppInfo.AppUserModelId -match $appIdentity -or $_.AppInfo.DisplayInfo.DisplayName -match $appDisplayName } | Sort-Object CreationTime -Descending)
        $sourceSession = $channel + ':notifications:' + $session
        if (!$config.enabled -or @($config.rules).Count -eq 0) { Finish 'ready' 'Notification interface available; no messages imported' @() $sourceSession $version $false 'notifications' }
        $items = New-Object System.Collections.Generic.List[object]
        $seen = [Collections.Hashtable]::new([StringComparer]::Ordinal)
        $null = [Windows.UI.Notifications.KnownNotificationBindings,Windows.UI.Notifications,ContentType=WindowsRuntime]
        foreach ($notice in $notices | Select-Object -First 200) {
            $binding = $notice.Notification.Visual.GetBinding([Windows.UI.Notifications.KnownNotificationBindings]::ToastGeneric)
            if ($null -eq $binding) { continue }
            $texts = @($binding.GetTextElements())
            if ($texts.Count -lt 2) { continue }
            $name = Normalize-Name ([string]$texts[0].Text)
            # Isolation precedes reading the remaining text, not just frontend rendering.
            if (!$name -or $isolated.ContainsKey($name) -or !$allowed.ContainsKey($name) -or $null -eq $allowed[$name] -or $seen.ContainsKey($name)) { continue }
            $seen[$name] = $true
            $preview = @($texts | Select-Object -Skip 1 | ForEach-Object { [string]$_.Text }) -join ' '
            if ($preview.Length -gt 500) { $preview = $preview.Substring(0,500) }
            $possible = $preview -match '\[\u6709\u4eba@\u6211\]'
            $id = '{0}:{1}:{2}' -f $notice.AppInfo.AppUserModelId,$notice.Id,$notice.CreationTime.ToUniversalTime().Ticks
            $items.Add(@{name=$name;preview=$preview;kind='unknown';unread=$null;unreadCount=$null;mentionedMe=$null;possibleMention=$possible;notificationId=$id})
        }
        Finish 'ready' 'Notification observation available; unread state is unknown' @($items.ToArray()) $sourceSession $version ($notices.Count -gt 200) 'notifications'
    } catch { return }
}
$clients = @(Get-Process -Name $processNames -ErrorAction SilentlyContinue)
if ($clients.Count -eq 0) { Finish 'not-running' 'Client not running' }
$anchor = $clients | Sort-Object StartTime | Select-Object -First 1
$notificationSession = '{0}:{1}' -f $anchor.Id,$anchor.StartTime.Ticks
$windows = @($clients | Where-Object { $_.MainWindowHandle -ne 0 -and ($isQq -or $_.MainWindowTitle -match '^(WeChat|\u5fae\u4fe1)$') })
if ($windows.Count -eq 0) { Try-Notifications $notificationSession ''; Finish 'window-unavailable' 'Client window unavailable; notifications not accessible' }
if ($windows.Count -ne 1) { Finish 'window-unavailable' 'Client main window unavailable or ambiguous' }
$client = $windows[0]
$version = ''
try { $version = $client.MainModule.FileVersionInfo.FileVersion } catch { }
$session = '{0}:{1}:{2}:{3}' -f $channel,$client.Id,$client.StartTime.Ticks,$client.MainWindowHandle
try {
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FromHandle($client.MainWindowHandle)
if ($isQq) {
    # TIM exposes nested panes with this exact name. Only the innermost container
    # qualifies; never scan the selected chat, contact list or group member pane.
    $listName = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, ([regex]::Unescape('\u4f1a\u8bdd\u5217\u8868')))
    $lists = @($root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listName) | Where-Object {
        $_.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listName).Count -eq 0
    })
} else {
    $listType = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::List)
    $lists = @($root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listType) | Where-Object { $_.Current.Name -match '^(\u4f1a\u8bdd|\u804a\u5929|Chats|Sessions)$' })
}
} catch { Try-Notifications $notificationSession $version; Finish 'accessibility-unavailable' 'Client UI Automation unavailable' @() $session $version }
if ($lists.Count -ne 1) { Try-Notifications $notificationSession $version; Finish 'accessibility-unavailable' 'No uniquely readable conversation list' @() $session $version }
if (!$config.enabled -or @($config.rules).Count -eq 0) { Finish 'ready' 'Read-only conversation list available; tracking is paused' @() $session $version }
$rowType = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
$rows = @($lists[0].FindAll([System.Windows.Automation.TreeScope]::Descendants, $rowType))
$candidates = New-Object System.Collections.Generic.List[object]
$counts = [Collections.Hashtable]::new([StringComparer]::Ordinal)
foreach ($row in $rows | Select-Object -First 200) {
    if ($row.Current.IsOffscreen) { continue }
    $rawName = [string]$row.Current.Name
    $title = Normalize-Name (($rawName -split "`r?`n")[0])
    if (!$title -or $isolated.ContainsKey($title) -or !$allowed.ContainsKey($title) -or $null -eq $allowed[$title]) { continue }
    $counts[$title] = 1 + [int]$counts[$title]
    $candidates.Add(@{name=$title;row=$row;raw=$rawName})
}
$result = New-Object System.Collections.Generic.List[object]
foreach ($candidate in $candidates) {
    if ($counts[$candidate.name] -ne 1) { continue }
    $row = $candidate.row
    $names = @($row.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { !$_.Current.IsOffscreen } | Select-Object -First 50 | ForEach-Object { [string]$_.Current.Name })
    # Read a value only after the row title passes explicit allow/isolation rules.
    # TIM's ValuePattern carries the conversation preview; no SetValue is used.
    $valuePreview = ''
    if ($isQq) {
        $pattern = $null
        if ($row.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
            $valuePreview = [string]([System.Windows.Automation.ValuePattern]$pattern).Current.Value
        }
    }
    $text = (@($candidate.raw) + $names + @([string]$row.Current.HelpText, $valuePreview)) -join "`n"
    # QQ preview content must not masquerade as an unread badge.
    $unreadText = if ($isQq) { @($candidate.raw, [string]$row.Current.HelpText) -join "`n" } else { $text }
    $unread = $null; $unreadCount = $null
    if ($unreadText -match '(?m)(?:^|\s)(\d{1,5})\s*\u6761\u672a\u8bfb(?:\u6d88\u606f)?(?:\s|$)') { $unread = $true; $unreadCount = [int]$Matches[1] }
    elseif ($unreadText -match '(?m)^\u672a\u8bfb\u6d88\u606f(?:\s|$)') { $unread = $true }
    $mention = $null
    $possible = $text -match '\[\u6709\u4eba@\u6211\]'
    $preview = @($names | Where-Object { $_ -and (Normalize-Name $_) -ne $candidate.name -and $_ -notmatch '^\d{1,2}:\d{2}$|^\d+\s*\u6761\u672a\u8bfb' }) -join ' '
    if ($valuePreview) { $preview = $valuePreview }
    if (!$preview) { $preview = (($candidate.raw -split "`r?`n" | Select-Object -Skip 1) -join ' ') }
    if ($preview.Length -gt 500) { $preview = $preview.Substring(0,500) }
    $result.Add(@{name=$candidate.name;preview=$preview;kind='unknown';unread=$unread;unreadCount=$unreadCount;mentionedMe=$mention;possibleMention=$possible})
}
Finish 'ready' 'Read-only visible conversation previews' @($result.ToArray()) $session $version ($rows.Count -gt 200)
