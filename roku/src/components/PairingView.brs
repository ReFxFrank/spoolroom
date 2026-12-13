' PairingView: big code, where to enter it, and a countdown. ApiTask fetches a
' fresh code by itself when this one expires, so nobody has to press anything.

sub init()
    m.pal = Palette()
    m.code = ""
    m.expiresInSec = 0
    m.codeClock = CreateObject("roTimespan")
    m.problem = ""

    mark = m.top.createChild("Poster")
    mark.uri = "pkg:/images/mark-132.png"
    mark.width = 132
    mark.height = 132
    mark.translation = [894, 108]

    AddLabel(m.top, "Pair this TV with SPOOLROOM", 0, 270, 1920, 54, true, m.pal.fg, "center")

    AddPanel(m.top, 510, 366, 900, 246, m.pal.raised, m.pal.line)
    m.codeLabel = AddLabel(m.top, "", 510, 408, 900, 150, true, m.pal.fg, "center")
    m.codeWait = AddLabel(m.top, "Getting a code...", 510, 465, 900, 36, false, m.pal.muted, "center")

    AddTextBlock(m.top, "On your phone, open SPOOLROOM > Settings > People > TVs and enter this code.", 330, 654, 1260, 36, 2, m.pal.fg2, "center")
    m.countdown = AddLabel(m.top, "", 0, 768, 1920, 30, false, m.pal.muted, "center")
    m.statusLabel = AddLabel(m.top, "", 240, 822, 1440, 30, false, m.pal.muted, "center")

    m.serverText = AddLabel(m.top, "", 96, 996, 1080, 24, false, m.pal.muted)
    m.keysText = AddLabel(m.top, "Back: exit", 1224, 996, 600, 24, false, m.pal.muted, "right")
    Refresh()
end sub

sub onPairing()
    p = m.top.pairing
    m.code = UCase(StrOf(p, "code"))
    m.expiresInSec = NumOr(p, "expiresInSec", 0)
    m.codeClock.Mark()
    Refresh()
end sub

sub onStatus()
    s = m.top.status
    if s = "waiting" or s = "approved"
        m.problem = ""
    else
        m.problem = s
    end if
    Refresh()
end sub

sub onServer()
    if m.top.serverLabel = ""
        m.serverText.text = ""
    else
        m.serverText.text = "Server: " + m.top.serverLabel
    end if
    if m.top.canChangeServer
        m.keysText.text = "*: change address    Back: exit"
    else
        m.keysText.text = "Back: exit"
    end if
end sub

sub onTick()
    Refresh()
end sub

' "ACD479" -> "ACD 479" (the owner types it without the space; SPOOLROOM ignores spaces).
function SpacedCode(code as string) as string
    if Len(code) = 6 then return Left(code, 3) + " " + Mid(code, 4)
    return code
end function

sub Refresh()
    hasCode = m.code <> ""
    m.codeLabel.text = SpacedCode(m.code)
    m.codeLabel.visible = hasCode
    m.codeWait.visible = not hasCode

    if hasCode
        secondsLeft = Int(m.expiresInSec - m.codeClock.TotalSeconds())
        if secondsLeft > 0
            m.countdown.text = "Code expires in " + FormatClock(secondsLeft) + ". A new one appears by itself."
        else
            m.countdown.text = "Code expired. Getting a new one..."
        end if
    else
        m.countdown.text = ""
    end if

    if m.problem <> ""
        m.statusLabel.color = m.pal.warning
        m.statusLabel.text = m.problem
    else if hasCode
        m.statusLabel.color = m.pal.muted
        m.statusLabel.text = "Waiting for approval..."
    else
        m.statusLabel.text = ""
    end if
end sub
