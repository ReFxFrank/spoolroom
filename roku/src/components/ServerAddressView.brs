' ServerAddressView: type the SPOOLROOM address with the remote. ApiTask checks it (https only,
' origin only, then GET /api/tv/hello must say SPOOLROOM) and saves it; this view only edits text.

sub init()
    m.pal = Palette()
    m.text = "https://"
    m.busy = false
    m.maxLength = 200

    AddLabel(m.top, "Your SPOOLROOM address", 0, 84, 1920, 54, true, m.pal.fg, "center")
    AddLabel(m.top, "Type the address you open SPOOLROOM at on your phone, like spoolroom.example.com.", 0, 168, 1920, 30, false, m.pal.fg2, "center")
    AddLabel(m.top, "The TV checks it, then shows a code to pair it.", 0, 210, 1920, 30, false, m.pal.fg2, "center")

    ' The text field.
    AddPanel(m.top, 330, 267, 1260, 99, m.pal.raised, m.pal.hotend)
    m.fieldX = 360
    m.fieldWidth = 1200
    m.fieldSize = 42
    m.field = AddLabel(m.top, "", m.fieldX, 288, 0, m.fieldSize, false, m.pal.fg)
    m.statusLabel = AddTextBlock(m.top, "", 330, 384, 1260, 30, 2, m.pal.muted, "center")

    BuildKeys()
    AddLabel(m.top, "OK: type      Replay: delete      Play: connect      Back: exit", 0, 996, 1920, 24, false, m.pal.muted, "center")
    m.focus = 0
    DrawKeys()
    DrawText()
end sub

' ------------------------------------------------------------------- keys ---

' One row of keys: each entry is [label, width in units]. A unit is 108 px wide plus a 12 px gap.
function KeyRows() as object
    letters1 = []
    for each ch in ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m"]
        letters1.Push({ label: ch, units: 1, kind: "char" })
    end for
    letters2 = []
    for each ch in ["n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z"]
        letters2.Push({ label: ch, units: 1, kind: "char" })
    end for
    digits = []
    for each ch in ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", ".", "-", ":"]
        digits.Push({ label: ch, units: 1, kind: "char" })
    end for
    shortcuts = [
        { label: "https://", units: 3, kind: "scheme" },
        { label: "http://", units: 3, kind: "scheme" },
        { label: ".com", units: 2, kind: "char" },
        { label: ".net", units: 2, kind: "char" },
        { label: ".org", units: 2, kind: "char" }
    ]
    actions = [
        { label: "Delete", units: 3, kind: "delete" },
        { label: "Clear", units: 3, kind: "clear" },
        { label: "Connect", units: 5, kind: "connect" }
    ]
    return [letters1, letters2, digits, shortcuts, actions]
end function

sub BuildKeys()
    m.keys = []
    rows = KeyRows()
    unit = 120
    keyH = 81
    top = 474
    for r = 0 to rows.Count() - 1
        row = rows[r]
        units = 0
        for each k in row
            units = units + k.units
        end for
        x = Int((1920 - (units * unit - 12)) / 2)
        y = top + r * (keyH + 12)
        for each k in row
            w = k.units * unit - 12
            node = {}
            node.def = k
            node.row = r
            node.x = x
            node.w = w
            node.center = x + w / 2
            node.edge = AddRect(m.top, x, y, w, keyH, m.pal.line)
            node.fill = AddRect(m.top, x + 3, y + 3, w - 6, keyH - 6, m.pal.surface)
            isAction = k.kind = "delete" or k.kind = "clear" or k.kind = "connect"
            node.label = AddLabel(m.top, k.label, x, y + 18, w, 36, isAction, m.pal.fg, "center")
            m.keys.Push(node)
            x = x + w + 12
        end for
    end for
end sub

sub DrawKeys()
    for i = 0 to m.keys.Count() - 1
        node = m.keys[i]
        if i = m.focus
            node.edge.color = m.pal.hotend
            node.fill.color = m.pal.hotend
            node.label.color = m.pal.onHotend
        else
            node.edge.color = m.pal.line
            node.fill.color = m.pal.surface
            if node.def.kind = "connect"
                node.label.color = m.pal.hotendText
            else
                node.label.color = m.pal.fg
            end if
        end if
    end for
end sub

' Left / Right move along the row (wrapping); Up / Down go to the nearest key in the next row.
sub MoveFocus(direction as string)
    current = m.keys[m.focus]
    if direction = "left" or direction = "right"
        rowKeys = []
        for i = 0 to m.keys.Count() - 1
            if m.keys[i].row = current.row then rowKeys.Push(i)
        end for
        at = 0
        for p = 0 to rowKeys.Count() - 1
            if rowKeys[p] = m.focus then at = p
        end for
        if direction = "left"
            at = at - 1
        else
            at = at + 1
        end if
        if at < 0 then at = rowKeys.Count() - 1
        if at >= rowKeys.Count() then at = 0
        m.focus = rowKeys[at]
    else
        targetRow = current.row - 1
        if direction = "down" then targetRow = current.row + 1
        best = -1
        bestDistance = 0
        for i = 0 to m.keys.Count() - 1
            if m.keys[i].row = targetRow
                distance = Abs(m.keys[i].center - current.center)
                if best < 0 or distance < bestDistance
                    best = i
                    bestDistance = distance
                end if
            end if
        end for
        if best >= 0 then m.focus = best
    end if
    DrawKeys()
end sub

sub PressKey(def as object)
    if def.kind = "char"
        Insert(def.label)
    else if def.kind = "scheme"
        SetScheme(def.label)
    else if def.kind = "delete"
        DeleteLast()
    else if def.kind = "clear"
        m.text = "https://"
        DrawText()
    else if def.kind = "connect"
        Connect()
    end if
end sub

' ------------------------------------------------------------------- text ---

sub Insert(chars as string)
    if Len(m.text) + Len(chars) > m.maxLength then return
    m.text = m.text + chars
    DrawText()
end sub

sub DeleteLast()
    if Len(m.text) > 0 then m.text = Left(m.text, Len(m.text) - 1)
    DrawText()
end sub

' The https:// and http:// keys replace the scheme at the start (or add one).
sub SetScheme(scheme as string)
    rest = m.text
    lower = LCase(rest)
    if Left(lower, 8) = "https://"
        rest = Mid(rest, 9)
    else if Left(lower, 7) = "http://"
        rest = Mid(rest, 8)
    end if
    m.text = scheme + rest
    DrawText()
end sub

sub Connect()
    if m.busy then return
    m.top.submit = m.text
end sub

' The typed text with a cursor; a long address shows its end ("...ple.com|").
sub DrawText()
    shown = m.text + "|"
    m.field.text = shown
    cut = 0
    while TextWidth(m.field) > m.fieldWidth and cut < Len(shown) - 1
        cut = cut + 1
        m.field.text = "..." + Mid(shown, cut + 1)
    end while
end sub

function TextWidth(label as object) as float
    rect = label.boundingRect()
    measured = 0.0
    if IsObjectValue(rect) then measured = NumOr(rect, "width", 0)
    if measured <= 0 then measured = EstimateTextWidth(label.text, m.fieldSize, false)
    return measured
end function

' ----------------------------------------------------------------- status ---

sub onStatus()
    status = m.top.status
    if not IsObjectValue(status) then return
    if IsStringValue(status.prefill) then m.text = status.prefill
    state = StrOf(status, "state")
    m.busy = state = "checking"
    m.statusLabel.text = StrOf(status, "message")
    if state = "error"
        m.statusLabel.color = m.pal.warning
    else if state = "ok"
        m.statusLabel.color = m.pal.success
    else
        m.statusLabel.color = m.pal.muted
    end if
    DrawText()
end sub

' ----------------------------------------------------------------- remote ---

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return false
    if key = "up" or key = "down" or key = "left" or key = "right"
        MoveFocus(key)
        return true
    else if key = "OK"
        PressKey(m.keys[m.focus].def)
        return true
    else if key = "replay" or key = "backspace"
        DeleteLast()
        return true
    else if key = "play"
        Connect()
        return true
    else if Left(key, 4) = "Lit_"
        ' Typing from the Roku mobile app's keyboard, when the device passes it on (unverified).
        ch = LCase(Mid(key, 5))
        if Len(ch) = 1 and Instr(1, "abcdefghijklmnopqrstuvwxyz0123456789.-:/", ch) > 0 then Insert(ch)
        return true
    end if
    ' Back and * belong to MainScene.
    return false
end function
