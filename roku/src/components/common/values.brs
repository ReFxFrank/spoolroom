' Pure value helpers shared by ApiTask and the views (safe on any thread).
' JSON from the server is never trusted to have the right types: every read
' goes through these so a missing or odd field can't crash the channel.

function IsNumberValue(v as dynamic) as boolean
    t = type(v)
    return t = "Integer" or t = "roInt" or t = "roInteger" or t = "LongInteger" or t = "roLongInteger" or t = "Float" or t = "roFloat" or t = "Double" or t = "roDouble"
end function

function IsStringValue(v as dynamic) as boolean
    t = type(v)
    return t = "String" or t = "roString"
end function

function IsArrayValue(v as dynamic) as boolean
    return type(v) = "roArray"
end function

function IsObjectValue(v as dynamic) as boolean
    return type(v) = "roAssociativeArray"
end function

' Number field of an associative array, or the fallback when it is missing or not a number.
function NumOr(aa as dynamic, key as string, fallback as dynamic) as dynamic
    if not IsObjectValue(aa) then return fallback
    v = aa[key]
    if IsNumberValue(v) then return v
    return fallback
end function

' String field of an associative array, or "" when it is missing or not a string.
function StrOf(aa as dynamic, key as string) as string
    if not IsObjectValue(aa) then return ""
    v = aa[key]
    if IsStringValue(v) then return v
    return ""
end function

function BoolOf(aa as dynamic, key as string) as boolean
    if not IsObjectValue(aa) then return false
    v = aa[key]
    t = type(v)
    if t = "Boolean" or t = "roBoolean" then return v
    return false
end function

function ArrayOf(aa as dynamic, key as string) as object
    if not IsObjectValue(aa) then return []
    v = aa[key]
    if IsArrayValue(v) then return v
    return []
end function

function ObjectOf(aa as dynamic, key as string) as dynamic
    if not IsObjectValue(aa) then return invalid
    v = aa[key]
    if IsObjectValue(v) then return v
    return invalid
end function

function ClampNum(v as dynamic, lo as dynamic, hi as dynamic) as dynamic
    if v < lo then return lo
    if v > hi then return hi
    return v
end function

function RoundInt(v as dynamic) as integer
    return Int(v + 0.5)
end function

' "#1a2b3c", "#1A2B3C" or AMS-style "#1A2B3CFF" -> "#1A2B3C"; anything else -> "".
' Never guesses: a value that isn't a clean hex color stays unknown.
function NormalizeHex(v as dynamic) as string
    if not IsStringValue(v) then return ""
    s = UCase(v.Trim())
    if Left(s, 1) <> "#" then return ""
    if Len(s) <> 7 and Len(s) <> 9 then return ""
    digits = "0123456789ABCDEF"
    for i = 2 to Len(s)
        if Instr(1, digits, Mid(s, i, 1)) = 0 then return ""
    end for
    return Left(s, 7)
end function

' "#1A2B3C" -> "0x1A2B3CFF" (SceneGraph color, fully opaque). Input must be normalized.
function HexToSgColor(hex as string) as string
    return "0x" + Mid(hex, 2, 6) + "FF"
end function

' The swatch colors of a spool or product: several for multi-color filament, one for solid,
' none when the hex is unknown.
function SpoolHexes(spool as dynamic) as object
    result = []
    for each c in ArrayOf(spool, "colors")
        h = NormalizeHex(c)
        if h <> "" then result.Push(h)
    end for
    if result.Count() >= 2 then return result
    result = []
    h = NormalizeHex(StrOf(spool, "hex"))
    if h <> "" then result.Push(h)
    return result
end function

function HexListLabel(hexes as object) as string
    if hexes.Count() = 0 then return "No hex"
    s = ""
    for each h in hexes
        if s <> "" then s = s + " / "
        s = s + h
    end for
    return s
end function

' Whole-number text without the leading space Str() adds: 41.6 -> "42".
function NumText(v as dynamic) as string
    return Str(RoundInt(v)).Trim()
end function

' Separator between short facts on one line.
function Sep() as string
    return "  " + Chr(183) + "  "
end function

function FormatGrams(g as dynamic) as string
    return NumText(g) + " g"
end function

' Minutes left in plain words: "1 h 12 min left", "45 min left", "under 1 min left".
function FormatMinutesLeft(minutes as dynamic) as string
    total = RoundInt(minutes)
    if total < 1 then return "under 1 min left"
    h = total \ 60
    mins = total mod 60
    if h = 0 then return NumText(mins) + " min left"
    if mins = 0 then return NumText(h) + " h left"
    return NumText(h) + " h " + NumText(mins) + " min left"
end function

' Seconds since the last update in plain words.
function FormatAgo(seconds as integer) as string
    if seconds < 2 then return "just now"
    if seconds < 60 then return NumText(seconds) + " s ago"
    if seconds < 3600 then return NumText(seconds \ 60) + " min ago"
    return NumText(seconds \ 3600) + " h ago"
end function

' "9:41" for a countdown.
function FormatClock(seconds as integer) as string
    if seconds < 0 then seconds = 0
    secs = seconds mod 60
    pad = ""
    if secs < 10 then pad = "0"
    return NumText(seconds \ 60) + ":" + pad + NumText(secs)
end function

' ------------------------------------------------------------- screen text ---
' Names from the server (printers, prints, spools, colors) can be in any script: MakerWorld
' models often have Chinese, Japanese or Korean names. The Roku system font draws Latin only,
' so text with other characters is drawn with the bundled CJK font (pkg:/fonts, a subset of
' Noto Sans CJK, see roku/scripts/subset-font.mjs). Characters neither font has (emoji,
' scripts outside the subset) are left out instead of showing as boxes.

' How a character can be drawn: 1 = the system font, 2 = the bundled CJK font, 0 = neither.
' Han and Hangul outside the subset's common sets still count as 2: the font draws its
' fallback glyph (U+3013) for those.
function GlyphClass(cp as integer) as integer
    if cp >= 32 and cp <= 126 then return 1
    if cp >= 160 and cp <= 383 then return 1
    if cp >= &h2010 and cp <= &h2027 then return 1
    if cp >= &h2030 and cp <= &h203A then return 1
    if cp = &h20AC or cp = &h2122 or cp = &h2116 or cp = &hD7 then return 1
    if cp >= &h370 and cp <= &h3FF then return 2
    if cp >= &h400 and cp <= &h45F then return 2
    if cp >= &h3000 and cp <= &h30FF then return 2
    if cp >= &h31F0 and cp <= &h31FF then return 2
    if cp >= &h3400 and cp <= &h4DBF then return 2
    if cp >= &h4E00 and cp <= &h9FFF then return 2
    if cp >= &hAC00 and cp <= &hD7A3 then return 2
    if cp >= &hF900 and cp <= &hFAFF then return 2
    if cp >= &hFF01 and cp <= &hFF9F then return 2
    return 0
end function

' { text, cjk }: the text as the TV can draw it (undrawable characters left out, control
' characters as spaces, spaces collapsed where something was left out) and whether it needs
' the CJK font.
function ScreenText(text as string) as object
    out = ""
    cjk = false
    dropped = false
    n = Len(text)
    for i = 1 to n
        ch = Mid(text, i, 1)
        cp = Asc(ch)
        if cp < 32
            out = out + " "
            dropped = true
        else
            c = GlyphClass(cp)
            if c = 0
                dropped = true
            else
                if c = 2 then cjk = true
                out = out + ch
            end if
        end if
    end for
    if dropped
        while Instr(1, out, "  ") > 0
            out = out.Replace("  ", " ")
        end while
        out = out.Trim()
    end if
    return { text: out, cjk: cjk }
end function

' A name as the TV shows it, or fallback when nothing drawable is left (e.g. emoji only).
function ShownName(text as string, fallback as string) as string
    shown = ScreenText(text).text.Trim()
    if shown = "" then return fallback
    return shown
end function

' The filament type a slot tile is labeled with: the server's `type` ("PLA Matte" for material
' "PLA" + line "PLA Matte"), else (an older server) the material, else the line.
function FilamentTypeOf(aa as dynamic) as string
    t = StrOf(aa, "type").Trim()
    if t <> "" then return t
    t = StrOf(aa, "material").Trim()
    if t <> "" then return t
    return StrOf(aa, "line").Trim()
end function

' Rough width of text in px at a font size, for shrink-to-fit when the device can't measure
' (Label.boundingRect() is 0 before rendering and off-device). Deliberately generous.
function EstimateTextWidth(text as string, size as integer, bold as boolean) as float
    narrow = " .,:;'!|/()[]-ijlIt" + Chr(183)
    total = 0.0
    n = Len(text)
    for i = 1 to n
        ch = Mid(text, i, 1)
        cp = Asc(ch)
        if cp >= &h2E80 or (cp >= &h1100 and cp <= &h11FF)
            total = total + 1.0
        else if Instr(1, narrow, ch) > 0
            total = total + 0.32
        else if cp = 77 or cp = 87 or cp = 109 or cp = 119
            total = total + 0.85
        else if cp >= 65 and cp <= 90
            total = total + 0.7
        else
            total = total + 0.6
        end if
    end for
    if bold then total = total * 1.07
    return total * size
end function

' Print hours in plain words: "12 h", "1 h", "under 1 h".
function FormatHours(hours as dynamic) as string
    h = RoundInt(hours)
    if hours < 1 then return "under 1 h"
    if h < 1 then h = 1
    return NumText(h) + " h"
end function

' A maintenance job's state line (dashboard.maintenance[]): "Overdue by 12 h", "Overdue now",
' "Due in 4 h", "Due in under 1 h". Anything else reads "Due soon".
function MaintenanceStatusText(item as dynamic) as string
    state = LCase(StrOf(item, "state"))
    if state = "overdue"
        over = NumOr(item, "hoursOver", -1)
        if over < 1 then return "Overdue now"
        return "Overdue by " + FormatHours(over)
    end if
    remaining = NumOr(item, "hoursLeft", -1)
    if remaining < 0 then return "Due soon"
    return "Due in " + FormatHours(remaining)
end function

' "Hotend", "Build plate", or the kind as sent.
function AccessoryKindLabel(kind as string) as string
    k = LCase(kind)
    if k = "hotend" then return "Hotend"
    if k = "build_plate" then return "Build plate"
    if k = "" then return "Accessory"
    return UCase(Left(kind, 1)) + Mid(kind, 2)
end function

' An accessory low-stock line (dashboard.accessoryLowStock[]): "No spares, keep 1", "1 spare, keep 2".
function AccessoryStockText(item as dynamic) as string
    inStock = RoundInt(NumOr(item, "inStock", 0))
    minIn = RoundInt(NumOr(item, "minInStock", 0))
    text = NumText(inStock) + " spares"
    if inStock <= 0 then text = "No spares"
    if inStock = 1 then text = "1 spare"
    if minIn > 0 then text = text + ", keep " + NumText(minIn)
    return text
end function

' A SPOOLROOM picture key: exactly 32 lowercase hex digits (anything else is never fetched).
function IsPictureKey(key as dynamic) as boolean
    if not IsStringValue(key) then return false
    if Len(key) <> 32 then return false
    for i = 1 to 32
        if Instr(1, "0123456789abcdef", Mid(key, i, 1)) = 0 then return false
    end for
    return true
end function

' Every slot (AMS trays and external holders) of a dashboard body that carries a valid picture key.
function SlotsWithPictures(data as dynamic) as object
    out = []
    for each printer in ArrayOf(data, "printers")
        slots = []
        for each unit in ArrayOf(printer, "amsUnits")
            for each slot in ArrayOf(unit, "slots")
                slots.Push(slot)
            end for
        end for
        external = ObjectOf(printer, "externalSpool")
        if external <> invalid then slots.Push(external)
        for each slot in slots
            if IsObjectValue(slot) and LCase(StrOf(slot, "state")) = "spool"
                picture = ObjectOf(slot, "picture")
                if picture <> invalid and IsPictureKey(StrOf(picture, "key")) then out.Push(slot)
            end if
        end for
    end for
    return out
end function

' ------------------------------------------------------ server address ---
' One zip works for every SPOOLROOM: a build without --site leaves the manifest's spoolroom_server
' empty (or a placeholder), and the TV asks for the address on first start ("Your SPOOLROOM
' address"). A build with --site (or --server for a dev build) bakes it in and skips that screen.

' A placeholder host from the docs or the public copy (example.com/.net/.org, a reserved .test
' name) means nobody set the server.
function IsPlaceholderHost(host as string) as boolean
    re = CreateObject("roRegex", "((^|\.)example\.(com|net|org)|(^|\.)test)$", "i")
    return re.IsMatch(host)
end function

' A host on the home network or this machine: localhost, 127.x, 10.x, 172.16-31.x, 192.168.x.
' Only these may use plain http:// (a dev server or the mock on the LAN).
function IsPrivateHost(host as string) as boolean
    h = LCase(host)
    if h = "localhost" then return true
    parts = h.Split(".")
    if parts.Count() <> 4 then return false
    nums = []
    for each part in parts
        if part = "" or Len(part) > 3 then return false
        for i = 1 to Len(part)
            if Instr(1, "0123456789", Mid(part, i, 1)) = 0 then return false
        end for
        n = Val(part, 10)
        if n > 255 then return false
        nums.Push(n)
    end for
    if nums[0] = 127 or nums[0] = 10 then return true
    if nums[0] = 192 and nums[1] = 168 then return true
    if nums[0] = 172 and nums[1] >= 16 and nums[1] <= 31 then return true
    return false
end function

' What someone typed on the TV -> { ok, origin, error }. origin is scheme://host[:port], lowercase,
' without a default port or trailing slash. https:// is assumed when no scheme is typed; http:// only
' for a private-network or loopback host. No path, query, user name or placeholder host.
function ParseServerAddress(text as dynamic) as object
    result = { ok: false, origin: "", error: "" }
    s = ""
    if IsStringValue(text) then s = text.Trim()
    lower = LCase(s)
    if s = "" or lower = "https://" or lower = "http://"
        result.error = "Type your SPOOLROOM address, like spoolroom.example.com."
        return result
    end if
    scheme = "https"
    if Left(lower, 8) = "https://"
        s = Mid(s, 9)
    else if Left(lower, 7) = "http://"
        scheme = "http"
        s = Mid(s, 8)
    else if Instr(1, s, "://") > 0
        result.error = "The address must start with https://."
        return result
    end if
    while Right(s, 1) = "/"
        s = Left(s, Len(s) - 1)
    end while
    if Instr(1, s, "/") > 0 or Instr(1, s, "?") > 0 or Instr(1, s, "#") > 0
        result.error = "Just the address, with nothing after it (no /page)."
        return result
    end if
    if Instr(1, s, "@") > 0
        result.error = "Just the address, without a user name."
        return result
    end if
    host = LCase(s)
    port = ""
    colon = Instr(1, host, ":")
    if colon > 0
        port = Mid(host, colon + 1)
        host = Left(host, colon - 1)
    end if
    hostRe = CreateObject("roRegex", "^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$", "")
    if host = "" or Len(host) > 253 or not hostRe.IsMatch(host)
        result.error = "That doesn't look like an address. Check it for typos."
        return result
    end if
    if colon > 0
        portRe = CreateObject("roRegex", "^[0-9]{1,5}$", "")
        portOk = portRe.IsMatch(port)
        if portOk then portOk = Val(port, 10) >= 1 and Val(port, 10) <= 65535
        if not portOk
            result.error = "The port after : must be a number from 1 to 65535."
            return result
        end if
        port = NumText(Val(port, 10))
    end if
    if IsPlaceholderHost(host)
        result.error = "That is the example address. Type your own SPOOLROOM address."
        return result
    end if
    if scheme = "http" and not IsPrivateHost(host)
        result.error = "Use https://. Plain http:// only works for a server on your home network."
        return result
    end if
    if (scheme = "https" and port = "443") or (scheme = "http" and port = "80") then port = ""
    origin = scheme + "://" + host
    if port <> "" then origin = origin + ":" + port
    result.ok = true
    result.origin = origin
    return result
end function

' The manifest's spoolroom_server as the channel uses it: the URL without trailing slashes, or ""
' when it is empty, not http(s) or a placeholder (then the TV asks for the address). Lenient on
' purpose: a dev build may point at any http:// mock.
function BakedServer(raw as dynamic) as string
    if not IsStringValue(raw) then return ""
    url = raw.Trim()
    while Right(url, 1) = "/"
        url = Left(url, Len(url) - 1)
    end while
    lower = LCase(url)
    if Left(lower, 8) <> "https://" and Left(lower, 7) <> "http://" then return ""
    host = LCase(ServerLabel(url))
    colon = Instr(1, host, ":")
    if colon > 0 then host = Left(host, colon - 1)
    if host = "" or IsPlaceholderHost(host) then return ""
    return url
end function

' "https://spoolroom.example.com" -> "spoolroom.example.com" (shown small on the pairing screen).
function ServerLabel(url as string) as string
    if LCase(Left(url, 8)) = "https://" then return Mid(url, 9)
    if LCase(Left(url, 7)) = "http://" then return Mid(url, 8)
    return url
end function
