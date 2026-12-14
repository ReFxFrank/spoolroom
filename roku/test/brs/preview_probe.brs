' Dumps the views' node trees (dashboard, address screen, pairing) with absolute positions for scripts/preview.mjs, which draws
' it as a PNG (an approximation: browser fonts, not Roku's). One scenario at a time:
'   == <scenario>
'   R x y w h color
'   L x y w size bold cjk align wrap maxLines color|text
'   P x y w h uri

sub Main()
    dash = CreateObject("roSGNode", "DashboardView")
    dash.data = ParseJson(Fixture("cjk"))
    Scenario("two-printers", dash)
    dash.data = ParseJson(Fixture("single"))
    Scenario("one-printer", dash)
    dash.data = ParseJson(Fixture("runoutMany"))
    Scenario("runout-many-units", dash)
    dash.data = ParseJson(Fixture("many"))
    Scenario("many-units", dash)
    dash.detailed = true
    Scenario("many-units-detailed", dash)
    dash.data = ParseJson(Fixture("cjk"))
    Scenario("detailed", dash)
    dash.detailed = false
    dash.data = ParseJson(Fixture("upkeep"))
    Scenario("upkeep-many", dash)
    dash.data = ParseJson(Fixture("upkeepFew"))
    Scenario("upkeep-few", dash)
    dash.data = ParseJson(Fixture("maintenanceOnly"))
    Scenario("upkeep-maintenance-only", dash)
    dash.data = ParseJson(Fixture("accessoriesOnly"))
    Scenario("upkeep-accessories-only", dash)
    dash.data = ParseJson(Fixture("upkeepNone"))
    Scenario("upkeep-none", dash)

    ' "Your SPOOLROOM address" (a build without --site), and pairing after it.
    addr = CreateObject("roSGNode", "ServerAddressView")
    addr.setFocus(true)
    Scenario("address-start", addr)
    for each ch in ["Lit_s", "Lit_p", "Lit_o", "Lit_o", "Lit_l", "Lit_r", "Lit_o", "Lit_o", "Lit_m", "Lit_.", "Lit_e", "Lit_x", "Lit_a", "Lit_m", "Lit_p", "Lit_l", "Lit_e", "Lit_.", "Lit_c", "Lit_o", "Lit_m", "down", "down", "down", "down", "right", "right"]
        _brs_.triggerKeyEvent(ch, true)
    end for
    Scenario("address-typed", addr)
    addr.status = { state: "checking", message: "Checking spoolroom.example.com..." }
    Scenario("address-checking", addr)
    addr.status = { state: "error", message: "That is the example address. Type your own SPOOLROOM address." }
    Scenario("address-error", addr)
    pairing = CreateObject("roSGNode", "PairingView")
    pairing.serverLabel = "spoolroom.example.com"
    pairing.canChangeServer = true
    pairing.pairing = { code: "ACD479", expiresInSec: 600 }
    pairing.status = "waiting"
    Scenario("pairing-typed-address", pairing)
end sub

sub Scenario(name as string, node as object)
    print "== " + name
    Dump(node, 0, 0)
end sub

function N(v as dynamic) as string
    return Str(Int(v)).Trim()
end function

sub Dump(node as object, ox as dynamic, oy as dynamic)
    if node.visible = false then return
    x = ox
    y = oy
    t = node.translation
    if type(t) = "roArray"
        if t.Count() >= 2
            if t[0] <> invalid then x = x + t[0]
            if t[1] <> invalid then y = y + t[1]
        end if
    end if
    kind = node.subtype()
    if kind = "Rectangle"
        print "R " + N(x) + " " + N(y) + " " + N(node.width) + " " + N(node.height) + " " + node.color
    else if kind = "Poster"
        print "P " + N(x) + " " + N(y) + " " + N(node.width) + " " + N(node.height) + " " + node.uri
    else if kind = "Label"
        font = node.font
        size = 24
        cjk = "0"
        if font <> invalid
            size = font.size
            if font.uri <> "" then cjk = "1"
        end if
        bold = "0"
        if node.id = "bold" then bold = "1"
        wrap = "0"
        if node.wrap then wrap = "1"
        print "L " + N(x) + " " + N(y) + " " + N(node.width) + " " + N(size) + " " + bold + " " + cjk + " " + node.horizAlign + " " + wrap + " " + N(node.maxLines) + " " + node.color + "|" + node.text
    end if
    for i = 0 to node.getChildCount() - 1
        Dump(node.getChild(i), x, y)
    end for
end sub
