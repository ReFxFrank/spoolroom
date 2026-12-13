' MainScene: remote control, mode switching and dialogs.
'
' Remote on the dashboard:
'   Left / Right  previous / next printer (when they don't all fit)
'   OK            compact <-> detailed view
'   * (Options)   Refresh now, Unpair this TV, Change server address (unless the build baked it in)
'   Replay        refresh now
'   Back          asks before leaving the channel
' On the pairing screen * offers Change server address; the address screen handles its own keys
' (ServerAddressView) and Back leaves the channel from both.

sub init()
    m.pal = Palette()
    m.top.backgroundUri = ""
    m.top.backgroundColor = m.pal.canvas
    ' Back is handled in onKeyEvent (with a confirmation on the dashboard).
    m.top.backExitsScene = false

    m.dashboardView = m.top.findNode("dashboardView")
    m.pairingView = m.top.findNode("pairingView")
    m.addressView = m.top.findNode("addressView")
    m.addressView.observeField("submit", "onAddressSubmit")
    m.dialog = invalid
    m.dialogKind = ""
    m.dialogChoices = []
    m.serverFixed = false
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
    m.api.observeField("serverFixed", "onApiServerFixed")
    m.api.observeField("addressStatus", "onApiAddressStatus")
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
    m.addressView.visible = mode = "address"
    m.pairingView.visible = mode = "pairing"
    m.dashboardView.visible = mode <> "pairing" and mode <> "address"
    FocusMode()
end sub

' The address screen types with the remote, so it holds the focus; elsewhere the scene does.
sub FocusMode()
    if m.mode = "address"
        m.addressView.setFocus(true)
    else
        m.top.setFocus(true)
    end if
end sub

' ---------------------------------------------------------------- ApiTask ---

sub onApiMode()
    mode = m.api.mode
    if mode <> "dashboard" and m.dialog <> invalid then CloseDialog()
    if mode <> "dashboard" then m.dashboardView.detailed = false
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

sub onApiServerFixed()
    m.serverFixed = m.api.serverFixed
    m.pairingView.canChangeServer = not m.serverFixed
end sub

sub onApiAddressStatus()
    m.addressView.status = m.api.addressStatus
end sub

sub onAddressSubmit()
    m.api.serverInput = m.addressView.submit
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

    if m.mode = "pairing" or m.mode = "address"
        if key = "back"
            m.top.exitApp = true
            return true
        else if key = "options" and m.mode = "pairing" and not m.serverFixed
            OpenDialog("pairingOptions", "Options", "This TV talks to " + m.serverLabel + ".", ["Change server address", "Close"])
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
        choices = ["Refresh now", "Unpair this TV"]
        if not m.serverFixed then choices.Push("Change server address")
        choices.Push("Close")
        OpenDialog("options", "Options", message, choices)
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
    m.dialogChoices = choices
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
    m.dialogChoices = []
    FocusMode()
end sub

sub onDialogResult()
    choice = m.dialog.result
    kind = m.dialogKind
    label = ""
    if choice >= 0 and choice < m.dialogChoices.Count() then label = m.dialogChoices[choice]
    CloseDialog()
    if kind = "exit"
        if choice = 1 then m.top.exitApp = true
    else if kind = "options"
        if label = "Refresh now"
            m.api.command = "refresh"
        else if label = "Unpair this TV"
            OpenDialog("unpair", "Unpair this TV?", "This TV forgets its SPOOLROOM access and shows a new pairing code. SPOOLROOM removes it from Settings > People > TVs.", ["Keep it paired", "Unpair"])
        else if label = "Change server address"
            OpenDialog("changeServer", "Change server address?", "This TV unpairs from " + m.serverLabel + " and asks for a new SPOOLROOM address.", ["Keep this address", "Change address"])
        end if
    else if kind = "pairingOptions"
        ' Nothing is paired yet, so no second question.
        if label = "Change server address" then m.api.command = "changeServer"
    else if kind = "unpair"
        if choice = 1 then m.api.command = "unpair"
    else if kind = "changeServer"
        if choice = 1 then m.api.command = "changeServer"
    end if
end sub
