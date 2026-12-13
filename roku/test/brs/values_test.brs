' Runs the channel's pure helpers (src/components/common/values.brs) in an
' off-device BrightScript interpreter (@rokucommunity/brs). Run by
' test/brs-values.test.mjs; prints "PASS <n>" or "FAIL ..." lines.

sub Main()
    m.failures = 0
    m.checks = 0

    ' NormalizeHex: only clean #RRGGBB / #RRGGBBAA, uppercased; never a guess.
    Expect(NormalizeHex("#1a2b3c"), "#1A2B3C", "lowercase hex")
    Expect(NormalizeHex("#1A2B3CFF"), "#1A2B3C", "AMS alpha dropped")
    Expect(NormalizeHex(" #ffffff "), "#FFFFFF", "trimmed")
    Expect(NormalizeHex("1A2B3C"), "", "no #")
    Expect(NormalizeHex("#12345"), "", "short")
    Expect(NormalizeHex("#GG0000"), "", "not hex")
    Expect(NormalizeHex(invalid), "", "null hex")
    Expect(NormalizeHex(42), "", "number")
    Expect(HexToSgColor("#1A2B3C"), "0x1A2B3CFF", "SceneGraph color")

    ' SpoolHexes: multi-color list wins, else the single hex, else nothing.
    ExpectList(SpoolHexes({ hex: "#F2A7C3", colors: ["#F2A7C3", "#f6d365", "#8FD3F4"] }), ["#F2A7C3", "#F6D365", "#8FD3F4"], "multi-color")
    ExpectList(SpoolHexes({ hex: "#000000" }), ["#000000"], "solid")
    ExpectList(SpoolHexes({ hex: invalid }), [], "unknown")
    ExpectList(SpoolHexes({ hex: "#000000", colors: ["#000000"] }), ["#000000"], "one-entry colors falls back to hex")
    ExpectList(SpoolHexes(invalid), [], "no spool")
    Expect(HexListLabel([]), "No hex", "no hex label")
    Expect(HexListLabel(["#000000", "#FFFFFF"]), "#000000 / #FFFFFF", "hex list label")

    ' Screen text: CJK needs the bundled font, emoji are left out, never boxes.
    st = ScreenText("Benchy x4")
    Expect(st.text, "Benchy x4", "latin text kept")
    Expect(st.cjk, false, "latin uses the system font")
    st = ScreenText("厨房手机支架")
    Expect(st.text, "厨房手机支架", "chinese kept")
    Expect(st.cjk, true, "chinese uses the CJK font")
    Expect(ScreenText("キーホルダー 키링").cjk, true, "kana and hangul use the CJK font")
    Expect(ScreenText("Caf" + Chr(233)).cjk, false, "latin-1 stays on the system font")
    Expect(ScreenText(Chr(128512) + " Dino  " + Chr(128512) + " x2").text, "Dino x2", "emoji left out, spaces collapsed")
    Expect(ShownName(Chr(128512), "Print (name not shown)"), "Print (name not shown)", "nothing drawable")
    Expect(ShownName("", "Printer"), "Printer", "empty name")

    ' Maintenance and accessory stock lines (dashboard.maintenance / accessoryLowStock, 2026-12-12).
    Expect(MaintenanceStatusText({ state: "overdue", hoursOver: 12.4 }), "Overdue by 12 h", "overdue hours")
    Expect(MaintenanceStatusText({ state: "overdue", hoursOver: 0 }), "Overdue now", "just overdue")
    Expect(MaintenanceStatusText({ state: "overdue" }), "Overdue now", "overdue without hours")
    Expect(MaintenanceStatusText({ state: "due_soon", hoursLeft: 4.4 }), "Due in 4 h", "due soon hours")
    Expect(MaintenanceStatusText({ state: "due_soon", hoursLeft: 0.3 }), "Due in under 1 h", "due within the hour")
    Expect(MaintenanceStatusText({ state: "due_soon" }), "Due soon", "due soon without hours")
    Expect(MaintenanceStatusText({ state: "overdue", hoursOver: 1 }), "Overdue by 1 h", "one hour")
    Expect(AccessoryKindLabel("hotend"), "Hotend", "hotend")
    Expect(AccessoryKindLabel("build_plate"), "Build plate", "plate")
    Expect(AccessoryKindLabel("spool_holder"), "Spool_holder", "unknown kind as sent")
    Expect(AccessoryStockText({ inStock: 0, minInStock: 1 }), "No spares, keep 1", "none")
    Expect(AccessoryStockText({ inStock: 1, minInStock: 2 }), "1 spare, keep 2", "one")
    Expect(AccessoryStockText({ inStock: 2, minInStock: 3 }), "2 spares, keep 3", "two")

    ' Slot picture keys: only 32 lowercase hex digits are ever fetched.
    Expect(IsPictureKey("5e1f0a2b3c4d5e6f708192a3b4c5d6e7"), true, "picture key")
    Expect(IsPictureKey("5E1F0A2B3C4D5E6F708192A3B4C5D6E7"), false, "uppercase key")
    Expect(IsPictureKey("../../secret"), false, "path key")
    Expect(IsPictureKey("5e1f0a2b3c4d5e6f708192a3b4c5d6e"), false, "short key")
    Expect(IsPictureKey(invalid), false, "no key")
    withPics = { printers: [{ amsUnits: [{ slots: [{ state: "spool", picture: { key: "5e1f0a2b3c4d5e6f708192a3b4c5d6e7" } }, { state: "unknown", picture: { key: "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a49" } }, { state: "spool", picture: { key: "bad" } }] }], externalSpool: { state: "spool", picture: { key: "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a49" } } }] }
    Expect(SlotsWithPictures(withPics).Count(), 2, "spool slots with a valid key, external holder included")
    Expect(SlotsWithPictures({}).Count(), 0, "no printers")
    Expect(FilamentTypeOf({ type: "PLA Matte", material: "PLA", line: "PLA Matte" }), "PLA Matte", "type wins")
    Expect(FilamentTypeOf({ material: "PLA", line: "PLA Matte" }), "PLA", "older server: material")
    Expect(FilamentTypeOf({ material: "", line: "PolyTerra" }), "PolyTerra", "no material: line")
    Expect(EstimateTextWidth("PLA Matte", 30, true) > EstimateTextWidth("PLA", 30, true), true, "longer is wider")
    Expect(EstimateTextWidth("厨房", 30, false), 60.0, "CJK is one em per character")

    ' The server address typed on the TV: https origin only; http only on the home network.
    ExpectAddress("spoolroom.example.org.uk", "https://spoolroom.example.org.uk", "no scheme: https assumed")
    ExpectAddress("https://SpoolRoom.Home.Arpa/", "https://spoolroom.home.arpa", "lowercased, trailing slash dropped")
    ExpectAddress("  https://spool.my-house.net:8443  ", "https://spool.my-house.net:8443", "port kept, trimmed")
    ExpectAddress("https://spool.my-house.net:443", "https://spool.my-house.net", "default port dropped")
    ExpectAddress("http://192.168.1.50:8787", "http://192.168.1.50:8787", "http on the LAN")
    ExpectAddress("http://10.0.0.7", "http://10.0.0.7", "http on 10.x")
    ExpectAddress("http://172.20.1.2:3000", "http://172.20.1.2:3000", "http on 172.16-31")
    ExpectAddress("http://localhost:3000", "http://localhost:3000", "http on localhost")
    ExpectAddressError("http://spool.my-house.net", "Use https://", "http on the internet")
    ExpectAddressError("http://172.32.0.1", "Use https://", "172.32 is not private")
    ExpectAddressError("http://192.168.1.300", "Use https://", "not an IPv4 address")
    ExpectAddressError("https://", "Type your SPOOLROOM address", "only the prefill")
    ExpectAddressError("", "Type your SPOOLROOM address", "empty")
    ExpectAddressError("ftp://spool.my-house.net", "must start with https://", "other scheme")
    ExpectAddressError("https://spool.my-house.net/settings", "no /page", "path")
    ExpectAddressError("https://spool.my-house.net?x=1", "no /page", "query")
    ExpectAddressError("https://me@spool.my-house.net", "user name", "user info")
    ExpectAddressError("https://spool..net", "typos", "empty label")
    ExpectAddressError("https://-spool.net", "typos", "leading hyphen")
    ExpectAddressError("https://spool.my-house.net:99999", "port", "port too big")
    ExpectAddressError("https://spool.my-house.net:", "port", "empty port")
    ExpectAddressError("https://spoolroom.example.com", "example address", "placeholder .com")
    ExpectAddressError("spoolroom.my.test", "example address", "placeholder .test")
    Expect(IsPlaceholderHost("latest.net"), false, "a name ending in test is not .test")
    Expect(IsPlaceholderHost("test"), true, "bare test")
    ' The manifest value: lenient (a dev build may use any http mock), placeholders mean "ask".
    Expect(BakedServer("https://spool.my-house.net/"), "https://spool.my-house.net", "baked https")
    Expect(BakedServer("http://203.0.113.10:8787"), "http://203.0.113.10:8787", "baked dev mock")
    Expect(BakedServer(""), "", "empty manifest: ask")
    Expect(BakedServer("https://spoolroom.example.com"), "", "placeholder: ask")
    Expect(BakedServer("https://spoolroom.my.test"), "", "public copy placeholder: ask")
    Expect(BakedServer("spool.my-house.net"), "", "no scheme: ask")
    Expect(BakedServer(invalid), "", "missing key: ask")
    Expect(ServerLabel("https://spool.my-house.net:8443"), "spool.my-house.net:8443", "label")

    ' Numbers and text.
    Expect(NumText(41.6), "42", "NumText rounds")
    Expect(NumText(7), "7", "NumText int")
    Expect(FormatGrams(811.5), "812 g", "grams")
    Expect(FormatMinutesLeft(72), "1 h 12 min left", "1 h 12")
    Expect(FormatMinutesLeft(45), "45 min left", "45 min")
    Expect(FormatMinutesLeft(120), "2 h left", "2 h")
    Expect(FormatMinutesLeft(0.2), "under 1 min left", "under a minute")
    Expect(FormatAgo(0), "just now", "just now")
    Expect(FormatAgo(12), "12 s ago", "seconds")
    Expect(FormatAgo(185), "3 min ago", "minutes")
    Expect(FormatAgo(7300), "2 h ago", "hours")
    Expect(FormatClock(581), "9:41", "countdown")
    Expect(FormatClock(65), "1:05", "countdown pad")
    Expect(FormatClock(-3), "0:00", "countdown floor")

    ' Defensive reads of server JSON.
    data = { refreshMs: 15000, name: "P1S", online: true, list: [1, 2], nested: { a: 1 } }
    Expect(NumOr(data, "refreshMs", 0), 15000, "NumOr present")
    Expect(NumOr(data, "name", -1), -1, "NumOr wrong type")
    Expect(NumOr(invalid, "x", 5), 5, "NumOr no object")
    Expect(StrOf(data, "name"), "P1S", "StrOf")
    Expect(StrOf(data, "refreshMs"), "", "StrOf wrong type")
    Expect(BoolOf(data, "online"), true, "BoolOf")
    Expect(BoolOf(data, "missing"), false, "BoolOf missing")
    Expect(ArrayOf(data, "list").Count(), 2, "ArrayOf")
    Expect(ArrayOf(data, "name").Count(), 0, "ArrayOf wrong type")
    Expect(ObjectOf(data, "nested") <> invalid, true, "ObjectOf")
    Expect(ObjectOf(data, "list") = invalid, true, "ObjectOf wrong type")
    Expect(ClampNum(150, 0, 100), 100, "clamp high")
    Expect(ClampNum(-5, 0, 100), 0, "clamp low")

    if m.failures = 0
        print "PASS " + Str(m.checks).Trim()
    else
        print "FAILED " + Str(m.failures).Trim() + " of " + Str(m.checks).Trim()
    end if
end sub

sub Expect(actual as dynamic, expected as dynamic, name as string)
    m.checks = m.checks + 1
    if actual <> expected
        m.failures = m.failures + 1
        print "FAIL " + name + ": got [" + ToText(actual) + "] expected [" + ToText(expected) + "]"
    end if
end sub

sub ExpectAddress(text as string, origin as string, name as string)
    parsed = ParseServerAddress(text)
    Expect(parsed.ok, true, name + " (ok; error: " + parsed.error + ")")
    Expect(parsed.origin, origin, name)
end sub

sub ExpectAddressError(text as string, wanted as string, name as string)
    parsed = ParseServerAddress(text)
    Expect(parsed.ok, false, name + " (refused)")
    Expect(Instr(1, parsed.error, wanted) > 0, true, name + ": [" + parsed.error + "] mentions [" + wanted + "]")
end sub

sub ExpectList(actual as object, expected as object, name as string)
    m.checks = m.checks + 1
    same = actual.Count() = expected.Count()
    if same
        for i = 0 to actual.Count() - 1
            if actual[i] <> expected[i] then same = false
        end for
    end if
    if not same
        m.failures = m.failures + 1
        print "FAIL " + name + ": got " + FormatJson(actual) + " expected " + FormatJson(expected)
    end if
end sub

function ToText(v as dynamic) as string
    if v = invalid then return "invalid"
    if IsStringValue(v) then return v
    return FormatJson(v)
end function
