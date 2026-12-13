' MainScene: remote control, mode switching and dialogs.
'
' Remote on the dashboard:
'   Left / Right  previous / next printer (when they don't all fit)
'   OK            compact <-> detailed view
'   * (Options)   Refresh now, Unpair this TV
'   Replay        refresh now
'   Back          asks before leaving the channel

sub init()
    m.pal = Palette()
    m.top.backgroundUri = ""
    m.top.backgroundColor = m.pal.canvas
    ' Back is handled in onKeyEvent (with a confirmation on the dashboard).
    m.top.backExitsScene = false

    m.dashboardView = m.top.findNode("dashboardView")
    m.pairingView = m.top.findNode("pairingView")
    m.dialog = invalid
    m.dialogKind = ""
    m.mode = "starting"
    m.ticks = 0
    m.serverLabel = ""

    if CreateObject("roAppInfo").GetValue("spoolroom_keep_awake") = "1" then KeepAwake()

    m.api = CreateObject("roSGNode", "ApiTask")
    m.api.observeField("mode", "onApiMode")
    m.api.observeField("pairing", "onApiPairing")
    m.api.observeField("pairingStatus", "onApiPairingStatus")
    m.api.observeField("dashboard", "onApiDashboard")
    m.api.observeField("net", "onApiNet")
    m.api.observeField("serverLabel", "onApiServerLabel")
    m.api.control = "run"

    m.ticker = m.top.findNode("ticker")
    m.ticker.observeField("fire", "onTick")
    m.ticker.control = "start"

    ShowMode("starting")
    m.top.setFocus(true)
end sub

' A wall dashboard shouldn't vanish behind the screensaver. Roku documents the
' Video node's disableScreenSaver field for this; an idle, hidden Video node is
' used only for that flag (no content is ever loaded). Turn it off with
' spoolroom_keep_awake=0 in the manifest.
sub KeepAwake()
    video = m.top.createChild("Video")
    video.id = "keepAwake"
    video.visible = false
    video.width = 2
    video.height = 2
    video.disableScreenSaver = true
end sub

sub ShowMode(mode as string)
    m.mode = mode
    m.pairingView.visible = mode = "pairing"
    m.dashboardView.visible = mode <> "pairing"
end sub

' ---------------------------------------------------------------- ApiTask ---

sub onApiMode()
    mode = m.api.mode
    if mode = "pairing" and m.dialog <> invalid then CloseDialog()
    if mode = "pairing" then m.dashboardView.detailed = false
    ShowMode(mode)
end sub

sub onApiPairing()
    m.pairingView.pairing = m.api.pairing
end sub

sub onApiPairingStatus()
    m.pairingView.status = m.api.pairingStatus
end sub

sub onApiDashboard()
    m.dashboardView.data = m.api.dashboard
end sub

sub onApiNet()
    m.dashboardView.net = m.api.net
end sub

sub onApiServerLabel()
    m.serverLabel = m.api.serverLabel
    m.pairingView.serverLabel = m.serverLabel
end sub

sub onTick()
    m.ticks = m.ticks + 1
    if m.mode = "pairing"
        m.pairingView.tick = m.ticks
    else
        m.dashboardView.tick = m.ticks
    end if
end sub

' ------------------------------------------------------------------ remote ---

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return false
    ' An open dialog keeps every key to itself.
    if m.dialog <> invalid then return true

    if m.mode = "pairing"
        if key = "back"
            m.top.exitApp = true
            return true
        end if
        return false
    end if

    if key = "back"
        OpenDialog("exit", "Leave SPOOLROOM?", "The dashboard stops updating until you open the channel again.", ["Stay", "Leave"])
        return true
    else if key = "options"
        message = "Read-only dashboard."
        if m.serverLabel <> "" then message = "Connected to " + m.serverLabel + ". Read-only dashboard."
        OpenDialog("options", "Options", message, ["Refresh now", "Unpair this TV", "Close"])
        return true
    else if key = "OK"
        m.dashboardView.detailed = not m.dashboardView.detailed
        return true
    else if key = "left"
        m.dashboardView.pageDelta = -1
        return true
    else if key = "right"
        m.dashboardView.pageDelta = 1
        return true
    else if key = "replay"
        m.api.command = "refresh"
        return true
    end if
    return false
end function

' ----------------------------------------------------------------- dialogs ---

sub OpenDialog(kind as string, title as string, message as string, choices as object)
    if m.dialog <> invalid then CloseDialog()
    m.dialogKind = kind
    m.dialog = m.top.createChild("ChoiceDialog")
    m.dialog.title = title
    m.dialog.message = message
    m.dialog.choices = choices
    m.dialog.observeField("result", "onDialogResult")
    ' The list is built when choices is set; focus it so Up/Down/OK work.
    list = m.dialog.findNode("list")
    if list <> invalid
        list.setFocus(true)
    else
        m.dialog.setFocus(true)
    end if
end sub

sub CloseDialog()
    if m.dialog = invalid then return
    m.dialog.unobserveField("result")
    m.top.removeChild(m.dialog)
    m.dialog = invalid
    m.dialogKind = ""
    m.top.setFocus(true)
end sub

sub onDialogResult()
    choice = m.dialog.result
    kind = m.dialogKind
    CloseDialog()
    if kind = "exit"
        if choice = 1 then m.top.exitApp = true
    else if kind = "options"
        if choice = 0
            m.api.command = "refresh"
        else if choice = 1
            OpenDialog("unpair", "Unpair this TV?", "This TV forgets its SPOOLROOM access and shows a new pairing code. SPOOLROOM removes it from Settings > People > TVs.", ["Keep it paired", "Unpair"])
        end if
    else if kind = "unpair"
        if choice = 1 then m.api.command = "unpair"
    end if
end sub
