' DashboardView: printers, their AMS slots, low stock and alerts, laid out for
' 1920x1080 and readable from across a room. Everything is rebuilt from the
' last good data on each update; the "Updated ... ago" line and the offline
' banner change every second without a rebuild.

' Screen frame: 96 px side margins and the header/footer bands stay inside
' the TV action-safe area.
function Frame() as object
    return { marginX: 96, width: 1728, contentTop: 144, bannerTop: 138, bannerHeight: 57, contentTopWithBanner: 213, bottom: 984, footerY: 996 }
end function

sub init()
    m.pal = Palette()
    m.frame = Frame()
    m.header = m.top.findNode("header")
    m.banner = m.top.findNode("banner")
    m.printers = m.top.findNode("printers")
    m.bottom = m.top.findNode("bottom")
    m.footer = m.top.findNode("footer")

    m.data = {}
    m.hasData = false
    m.page = 0
    m.pageCount = 1
    m.lastOk = CreateObject("roTimespan")
    m.netOk = true
    m.netMessage = ""
    m.retryInSec = 0
    m.netClock = CreateObject("roTimespan")

    BuildHeader()
    BuildBanner()
    m.hints = AddLabel(m.footer, "", m.frame.marginX, m.frame.footerY, m.frame.width, 27, false, m.pal.muted)
    Render()
end sub

' ------------------------------------------------------------ field events ---

sub onData()
    data = m.top.data
    if not IsObjectValue(data) then data = {}
    m.data = data
    m.hasData = data.Count() > 0
    if m.hasData
        m.lastOk.Mark()
        m.netOk = true
    else
        m.page = 0
    end if
    UpdateStatus()
    Render()
end sub

sub onNet()
    net = m.top.net
    if not IsObjectValue(net) then return
    wasOk = m.netOk
    m.netOk = BoolOf(net, "ok")
    m.netMessage = StrOf(net, "message")
    m.retryInSec = NumOr(net, "retryInSec", 0)
    m.netClock.Mark()
    UpdateStatus()
    ' The banner takes room from the printers, so a change of state needs a new layout.
    if wasOk <> m.netOk then Render()
end sub

sub onDetailed()
    ' Keep the same printers on screen when switching between 2-up and 1-up.
    if m.top.detailed
        m.page = m.page * 2
    else
        m.page = m.page \ 2
    end if
    Render()
end sub

sub onPageDelta()
    if m.pageCount <= 1 then return
    m.page = (m.page + m.top.pageDelta + m.pageCount) mod m.pageCount
    Render()
end sub

sub onTick()
    UpdateStatus()
end sub

' ------------------------------------------------------------ header, banner ---

sub BuildHeader()
    mark = m.header.createChild("Poster")
    mark.uri = "pkg:/images/mark-60.png"
    mark.width = 60
    mark.height = 60
    mark.translation = [m.frame.marginX, 45]
    AddLabel(m.header, "SPOOLROOM", m.frame.marginX + 78, 51, 0, 42, true, m.pal.fg)
    m.pageLabel = AddLabel(m.header, "", 660, 60, 600, 30, false, m.pal.muted, "center")
    m.updated = AddLabel(m.header, "Connecting to SPOOLROOM...", 1224, 60, 600, 30, false, m.pal.muted, "right")
end sub

sub BuildBanner()
    f = m.frame
    AddRect(m.banner, f.marginX, f.bannerTop, f.width, f.bannerHeight, m.pal.warningBg)
    AddRect(m.banner, f.marginX, f.bannerTop, 9, f.bannerHeight, m.pal.warning)
    m.bannerText = AddLabel(m.banner, "", f.marginX + 33, f.bannerTop + 12, f.width - 54, 28, false, m.pal.warning)
end sub

sub UpdateStatus()
    if m.hasData
        m.updated.text = "Updated " + FormatAgo(m.lastOk.TotalSeconds())
    else if m.netOk
        m.updated.text = "Connecting to SPOOLROOM..."
    else
        m.updated.text = "Not connected"
    end if

    m.banner.visible = not m.netOk
    if m.netOk then return
    retry = m.retryInSec - m.netClock.TotalSeconds()
    retryText = "Retrying now..."
    if retry > 0 then retryText = "Retrying in " + NumText(retry) + " s."
    reason = ""
    if m.netMessage <> "" then reason = " (" + m.netMessage + ")"
    if m.hasData
        m.bannerText.text = "Can't reach SPOOLROOM" + reason + ". Showing data from " + FormatAgo(m.lastOk.TotalSeconds()) + ". " + retryText
    else
        m.bannerText.text = "Can't reach SPOOLROOM" + reason + ". " + retryText
    end if
end sub

' ------------------------------------------------------------------ layout ---

sub Render()
    RemoveAllChildren(m.printers)
    RemoveAllChildren(m.bottom)
    f = m.frame
    detailed = m.top.detailed

    top = f.contentTop
    if not m.netOk then top = f.contentTopWithBanner

    ' Bottom band, from the footer up: maintenance and low stock in one strip (compact view
    ' only), then alerts. One strip for both, so the AMS tiles keep their height.
    areaBottom = f.bottom
    maintenance = ArrayOf(m.data, "maintenance")
    stock = LowStockItems(ArrayOf(m.data, "lowStock"), ArrayOf(m.data, "accessoryLowStock"))
    if not detailed and (maintenance.Count() > 0 or stock.Count() > 0)
        stripHeight = 96
        areaBottom = areaBottom - stripHeight
        DrawAttentionStrip(m.bottom, maintenance, stock, f.marginX, areaBottom, f.width)
        areaBottom = areaBottom - 12
    end if
    alerts = ArrayOf(m.data, "alerts")
    if alerts.Count() > 0
        areaBottom = areaBottom - 45
        DrawAlerts(m.bottom, alerts, f.marginX, areaBottom, f.width)
        areaBottom = areaBottom - 12
    end if

    printers = ArrayOf(m.data, "printers")
    count = printers.Count()
    perPage = 2
    if detailed or count = 1 then perPage = 1
    m.pageCount = 1
    if count > 0 then m.pageCount = (count + perPage - 1) \ perPage
    if m.page >= m.pageCount then m.page = m.pageCount - 1
    if m.page < 0 then m.page = 0

    if not m.hasData
        AddTextBlock(m.printers, "Loading your printers and spools...", f.marginX, top + 210, f.width, 36, 2, m.pal.muted, "center")
    else if count = 0
        AddTextBlock(m.printers, "No printers yet. When your printers are connected in SPOOLROOM, they show up here.", f.marginX + 192, top + 180, f.width - 384, 36, 3, m.pal.muted, "center")
    else
        first = m.page * perPage
        shown = count - first
        if shown > perPage then shown = perPage
        gap = 24
        width = Int((f.width - (perPage - 1) * gap) / perPage)
        for i = 0 to shown - 1
            DrawPrinter(m.printers, printers[first + i], f.marginX + i * (width + gap), top, width, areaBottom - top, detailed)
        end for
    end if

    UpdatePageLabel(count, perPage)
    UpdateHints(detailed)
end sub

sub UpdatePageLabel(count as integer, perPage as integer)
    if m.pageCount <= 1
        m.pageLabel.text = ""
        return
    end if
    first = m.page * perPage + 1
    last = first + perPage - 1
    if last > count then last = count
    if first = last
        m.pageLabel.text = "Printer " + NumText(first) + " of " + NumText(count)
    else
        m.pageLabel.text = "Printers " + NumText(first) + "-" + NumText(last) + " of " + NumText(count)
    end if
end sub

sub UpdateHints(detailed as boolean)
    hints = []
    if m.pageCount > 1 then hints.Push("Left / Right: more printers")
    if detailed
        hints.Push("OK: compact view")
    else
        hints.Push("OK: detailed view")
    end if
    hints.Push("*: options")
    hints.Push("Back: exit")
    text = ""
    for each h in hints
        if text <> "" then text = text + "      "
        text = text + h
    end for
    m.hints.text = text
end sub

' ---------------------------------------------------------------- printers ---

function StateLabel(state as string) as string
    labels = { idle: "Idle", printing: "Printing", paused: "Paused", finished: "Finished", failed: "Failed", offline: "Offline" }
    if labels.DoesExist(state) then return labels[state]
    if state = "" then return "Unknown"
    return UCase(Left(state, 1)) + Mid(state, 2)
end function

sub DrawStatePill(parent as object, state as string, x as dynamic, y as dynamic)
    pal = m.pal
    fill = pal.raised
    textColor = pal.fg2
    if state = "printing"
        fill = pal.hotend
        textColor = pal.onHotend
    else if state = "paused"
        fill = pal.warningBg
        textColor = pal.warning
    else if state = "finished"
        fill = pal.successBg
        textColor = pal.success
    else if state = "failed"
        fill = pal.dangerBg
        textColor = pal.danger
    else if state = "offline"
        fill = pal.sunken
        textColor = pal.muted
    end if
    AddRect(parent, x, y, 240, 51, fill)
    AddLabel(parent, StateLabel(state), x, y + 9, 240, 30, true, textColor, "center")
end sub

sub DrawPrinter(parent as object, printer as dynamic, x as dynamic, y as dynamic, w as integer, h as integer, detailed as boolean)
    pal = m.pal
    g = parent.createChild("Group")
    g.translation = [x, y]
    AddPanel(g, 0, 0, w, h, pal.surface, pal.line)
    pad = 30
    cw = w - 2 * pad

    online = BoolOf(printer, "online")
    state = LCase(StrOf(printer, "state"))
    if state = ""
        state = "offline"
        if online then state = "idle"
    end if

    ' Row 1: name and state.
    name = ShownName(StrOf(printer, "name"), "Printer")
    AddLabel(g, name, pad, 24, cw - 264, 42, true, pal.fg)
    DrawStatePill(g, state, w - pad - 240, 21)

    ' Row 2: job (or what the printer is doing) and model.
    job = StrOf(printer, "jobName")
    ' A print name with nothing the TV can draw (e.g. emoji only) still says there is a print.
    jobText = ShownName(job, "Print (name not shown)")
    jobColor = pal.fg2
    if job = ""
        jobColor = pal.muted
        jobText = "No job running"
        if state = "offline" then jobText = "Printer is offline"
    end if
    ' The server's English title for a name in another script follows the name.
    english = StrOf(printer, "jobNameEnglish")
    if job <> "" and english <> "" then jobText = jobText + "  " + Chr(183) + "  " + english
    AddLabel(g, jobText, pad, 81, cw - 216, 30, false, jobColor)
    AddLabel(g, StrOf(printer, "model"), w - pad - 204, 84, 204, 27, false, pal.muted, "right")

    ' Rows 3-4: progress bar, percent, time left, layers.
    amsTop = 138
    pct = NumOr(printer, "progressPct", -1)
    if pct >= 0 and (job <> "" or state = "printing" or state = "paused")
        barColor = pal.hotend
        if state = "paused" then barColor = pal.warning
        if state = "failed" then barColor = pal.danger
        if state = "finished" then barColor = pal.success
        AddMeter(g, pad, 132, cw, 12, pct, barColor, pal.raised)
        AddLabel(g, NumText(ClampNum(pct, 0, 100)) + " %", pad, 153, 150, 30, true, pal.fg)
        remaining = NumOr(printer, "remainingMin", -1)
        if remaining >= 0 and state <> "finished" then AddLabel(g, FormatMinutesLeft(remaining), pad + 150, 156, cw - 450, 27, false, pal.fg2)
        layer = NumOr(printer, "layer", -1)
        totalLayers = NumOr(printer, "totalLayers", -1)
        if layer >= 0 and totalLayers > 0 then AddLabel(g, "Layer " + NumText(layer) + " / " + NumText(totalLayers), w - pad - 300, 156, 300, 27, false, pal.muted, "right")
        amsTop = 207
        ' Run-out warning (optional, only while a print runs): the server's own text, in amber.
        runout = ObjectOf(printer, "runout")
        runoutText = ""
        if runout <> invalid and (state = "printing" or state = "paused") then runoutText = StrOf(runout, "text")
        if runoutText <> ""
            AddLabel(g, runoutText, pad, 189, cw, 27, true, pal.warning)
            amsTop = 237
        end if
    end if

    ' AMS units (and the external spool holder) as rows of slot tiles.
    units = []
    for each unit in ArrayOf(printer, "amsUnits")
        if IsObjectValue(unit) then units.Push({ title: UnitTitle(unit), label: StrOf(unit, "label"), detail: UnitDetail(unit), slots: ArrayOf(unit, "slots"), external: false })
    end for
    ' The external holder is shown when it has a spool, or always in the detailed view.
    external = ObjectOf(printer, "externalSpool")
    if external <> invalid
        if detailed or LCase(StrOf(external, "state")) = "spool" then units.Push({ title: "External spool", label: "External", detail: "", slots: [external], external: true })
    end if
    if units.Count() = 0
        AddLabel(g, "No AMS on this printer", pad, amsTop + 6, cw, 28, false, pal.muted)
        return
    end if

    ' Units flow left to right in rows of slot tiles, so an external holder can sit
    ' beside an AMS when there is room. Tiles grow tall to fill the card when the rows
    ' fit (SlotLayout). A full-width panel tries big tiles first and falls back to
    ' compact ones when big ones would hide units.
    limit = h - 18
    layout = SlotLayout(units, cw, amsTop, limit, cw >= 1200)
    if layout.big and layout.shown < units.Count() then layout = SlotLayout(units, cw, amsTop, limit, false)

    rowY = amsTop
    for each row in layout.rows
        x = pad
        for k = 0 to row.Count() - 1
            unit = units[row[k]]
            span = unit.slots.Count()
            if span < 1 then span = 1
            spanW = span * (layout.tileW + layout.gap) - layout.gap
            headerW = spanW
            if k = row.Count() - 1 then headerW = cw - (x - pad)
            DrawUnit(g, unit, x, rowY, headerW, spanW, layout)
            x = x + spanW + layout.gap
        end for
        rowY = rowY + layout.rowH
    end for
    if layout.shown < units.Count()
        more = "+" + NumText(units.Count() - layout.shown) + " more"
        if not detailed then more = more + " (OK: detailed view)"
        AddLabel(g, more, pad, rowY, cw, 27, false, pal.muted)
    end if
end sub

' Plans rows of slot tiles: which units go in which row, tile size, and how many rows fit
' above limit (leaving room for a "+N more" line when not all do). In order:
'   1. tall tiles in the usual columns, when every row fits at a tall height;
'   2. tall tiles with every unit in one row (an AMS and the external spool side by side,
'      narrower), when they stay wide enough;
'   3. short tiles (the original strip), as many rows as fit.
' Tall tiles grow with the card (up to maxH), so one AMS fills a printer card.
function SlotLayout(units as object, cw as integer, top as integer, limit as integer, big as boolean) as object
    gap = 18
    headerH = 42
    minTile = 174
    shortH = 168
    tallMin = 324
    maxH = 420
    minTallW = 132
    if big
        minTile = 300
        shortH = 246
        tallMin = 360
        maxH = 540
        minTallW = 240
    end if
    cols = Int((cw + gap) / (minTile + gap))
    total = 0
    for each unit in units
        span = unit.slots.Count()
        if span < 1 then span = 1
        if span > cols then cols = span
        total = total + span
    end for
    if cols < 1 then cols = 1
    rows = FlowRows(units, cols)

    tallH = TallTileHeight(top, limit, rows.Count(), headerH, gap, maxH)
    if tallH >= tallMin then return LayoutOf(rows, rows.Count(), cols, cw, gap, headerH, tallH, big, true)
    if rows.Count() > 1
        oneW = Int((cw - (total - 1) * gap) / total)
        tallH = TallTileHeight(top, limit, 1, headerH, gap, maxH)
        if oneW >= minTallW and tallH >= tallMin then return LayoutOf(FlowRows(units, total), 1, total, cw, gap, headerH, tallH, big, true)
    end if

    rowH = headerH + shortH + gap
    fit = RowsThatFit(top, rowH, headerH + shortH, limit, rows.Count())
    if fit < rows.Count() then fit = RowsThatFit(top, rowH, headerH + shortH, limit - 42, rows.Count())
    return LayoutOf(rows, fit, cols, cw, gap, headerH, shortH, big, false)
end function

' Units into rows of at most cols slots (a unit is never split).
function FlowRows(units as object, cols as integer) as object
    rows = []
    row = []
    used = 0
    for i = 0 to units.Count() - 1
        span = units[i].slots.Count()
        if span < 1 then span = 1
        if used + span > cols and row.Count() > 0
            rows.Push(row)
            row = []
            used = 0
        end if
        row.Push(i)
        used = used + span
    end for
    if row.Count() > 0 then rows.Push(row)
    return rows
end function

' The tile height that lets n rows (each a unit header over tiles) fill top..limit, capped at maxH.
function TallTileHeight(top as integer, limit as integer, n as integer, headerH as integer, gap as integer, maxH as integer) as integer
    if n < 1 then n = 1
    tileH = Int((limit - top - (n - 1) * gap) / n) - headerH
    if tileH > maxH then tileH = maxH
    return tileH
end function

function LayoutOf(rows as object, fit as integer, cols as integer, cw as integer, gap as integer, headerH as integer, tileH as integer, big as boolean, tall as boolean) as object
    tileW = Int((cw - (cols - 1) * gap) / cols)
    shownRows = []
    shown = 0
    for r = 0 to fit - 1
        shownRows.Push(rows[r])
        shown = shown + rows[r].Count()
    end for
    return { rows: shownRows, shown: shown, tileW: tileW, tileH: tileH, rowH: headerH + tileH + gap, gap: gap, big: big, tall: tall }
end function

function RowsThatFit(top as integer, rowH as integer, lastRowH as integer, limit as integer, totalRows as integer) as integer
    rows = 0
    while rows < totalRows and top + rows * rowH + lastRowH <= limit
        rows = rows + 1
    end while
    return rows
end function

function AmsModelName(model as string) as string
    names = { ams: "AMS", ams_lite: "AMS lite", ams2_pro: "AMS 2 Pro", ams_ht: "AMS HT" }
    if names.DoesExist(model) then return names[model]
    return model
end function

function UnitTitle(unit as object) as string
    label = StrOf(unit, "label")
    model = AmsModelName(LCase(StrOf(unit, "model")))
    if label = "" then return model
    if model = "" or LCase(model) = LCase(label) then return label
    return label + Sep() + model
end function

function UnitDetail(unit as object) as string
    parts = []
    humidity = NumOr(unit, "humidityPct", -1)
    if humidity >= 0 then parts.Push("Humidity " + NumText(humidity) + " %")
    temp = NumOr(unit, "tempC", -1000)
    if temp > -1000 then parts.Push(NumText(temp) + " " + Chr(176) + "C")
    text = ""
    for each p in parts
        if text <> "" then text = text + Sep()
        text = text + p
    end for
    return text
end function

' One unit: its title (and humidity / temperature) over its row of tiles.
sub DrawUnit(parent as object, unit as object, x as dynamic, y as dynamic, headerW as integer, spanW as integer, layout as object)
    pal = m.pal
    title = unit.title
    ' A lone external holder in a narrow column: the short title fits.
    if unit.external and spanW < 300 then title = "External"
    ' A one-slot unit (AMS HT) in a narrow column: its label only, and no room for humidity.
    detail = unit.detail
    if spanW < 300 and headerW < 300
        if unit.label <> "" then title = unit.label
        detail = ""
    end if
    titleW = headerW
    if detail <> "" then titleW = Int(headerW * 0.55)
    FitText(parent, title, x, y + 3, titleW, 28, 21, true, pal.fg2, 1)
    if detail <> "" then AddLabel(parent, detail, x + titleW, y + 6, headerW - titleW, 25, false, pal.muted, "right")
    for j = 0 to unit.slots.Count() - 1
        DrawTile(parent, unit.slots[j], x + j * (layout.tileW + layout.gap), y + 42, layout.tileW, layout.tileH, layout.big, layout.tall)
    end for
end sub

' ------------------------------------------------------------------- tiles ---

function SourceLabel(source as string) as string
    if source = "weighed" then return "weighed"
    if source = "estimate" then return "estimated"
    if source = "ams" then return "from AMS"
    return source
end function

' The grams bar: amber when the spool is nearly empty, else light grey.
function MeterColor(pct as dynamic) as string
    if pct <= 15 then return m.pal.warning
    return m.pal.fg2
end function

sub DrawTile(parent as object, slot as dynamic, x as dynamic, y as dynamic, w as integer, h as integer, big as boolean, tall as boolean)
    pal = m.pal
    g = parent.createChild("Group")
    g.translation = [x, y]
    state = LCase(StrOf(slot, "state"))
    active = BoolOf(slot, "active")
    spool = ObjectOf(slot, "spool")
    if spool = invalid and state = "spool" then state = "unknown"
    label = StrOf(slot, "label")

    fill = pal.raised
    if state = "empty" then fill = pal.sunken
    border = pal.line
    if active then border = pal.hotend
    AddPanel(g, 0, 0, w, h, fill, border)

    pad = 12
    labelSize = 27
    if tall
        pad = 15
        labelSize = 33
    end if
    if big
        pad = 18
        labelSize = 30
        if tall
            pad = 21
            labelSize = 36
        end if
    end if
    labelColor = pal.fg
    if state = "empty" then labelColor = pal.muted
    ' Slot label left, "IN USE" right; in a narrow tile "IN USE" shrinks before the label is cut.
    labelW = w - 2 * pad
    if active
        inUseW = labelW - Int(EstimateTextWidth(label, labelSize, true)) - 6
        if inUseW > Int(labelW * 0.6) then inUseW = Int(labelW * 0.6)
        inUse = FitText(g, "IN USE", w - pad - inUseW, pad + 3, inUseW, labelSize - 9, 15, true, pal.hotendText, 1, "right")
        labelW = labelW - inUseW
        inUse.label.translation = [w - pad - inUseW, pad - 3 + labelSize - inUse.size - 3]
    end if
    FitText(g, label, pad, pad - 3, labelW, labelSize, 21, true, labelColor, 1)

    if state = "empty"
        AddLabel(g, "Empty", pad, Int(h / 2) - 15, w - 2 * pad, 30, false, pal.muted, "center")
        return
    end if
    unclaimed = invalid
    if state <> "spool"
        ' A tray the AMS has read but SPOOLROOM has no spool for: what the AMS reports.
        unclaimed = ObjectOf(slot, "unclaimed")
        if unclaimed = invalid
            FitText(g, "Unknown", pad, Int(h / 2) - 24, w - 2 * pad, 28, 21, false, pal.muted, 1, "center")
            FitText(g, "not read yet", pad, Int(h / 2) + 9, w - 2 * pad, 23, 18, false, pal.muted, 1, "center")
            return
        end if
    end if

    if tall
        ' The spool's picture, once ApiTask has downloaded it (slot.picture.localUri).
        pictureUri = ""
        picture = ObjectOf(slot, "picture")
        if spool <> invalid and picture <> invalid
            uri = StrOf(picture, "localUri")
            if Left(uri, 5) = "tmp:/" then pictureUri = uri
        end if
        DrawTallTile(g, spool, unclaimed, w, h, pad, pad + LineHeight(labelSize) + 3, big, fill, pictureUri)
    else if unclaimed <> invalid
        DrawUnclaimed(g, unclaimed, w, pad, big, fill)
    else
        DrawShortTile(g, spool, w, pad, big, fill)
    end if
end sub

' A tall tile (the cards have room): a wide swatch band, then big type, grams and bar, color
' name and hex, in the detailed view also brand, code and where the grams come from. Text
' shrinks to fit and wraps to a second line before it is ever cut. The swatch takes the height
' the text leaves. spool or unclaimed is set (a read tray SPOOLROOM has no spool for).
sub DrawTallTile(g as object, spool as dynamic, unclaimed as dynamic, w as integer, h as integer, pad as integer, swatchTop as integer, big as boolean, fill as string, pictureUri = "" as string)
    tw = w - 2 * pad
    below = g.createChild("Group")
    swatchGap = 15
    minSwatch = 42
    maxSwatch = 150
    if big
        minSwatch = 72
        maxSwatch = 180
    end if
    ' All text first. When the swatch would get too small, lines go in this order: the color
    ' name's second line, a multi-color hex list's third, the byline's second (big tiles),
    ' the hex list's second, the byline, and last the type's second line (cut with "...").
    ' Lines: [type, color name, hex list, byline].
    tries = [[2, 2, 3, 2], [2, 1, 3, 2], [2, 1, 3, 1], [2, 1, 2, 1], [2, 1, 1, 1], [2, 1, 1, 0], [1, 1, 1, 0]]
    swatchH = 0
    for each lines in tries
        RemoveAllChildren(below)
        belowH = TallTileText(below, spool, unclaimed, pad, tw, big, lines)
        swatchH = h - pad - swatchTop - swatchGap - belowH
        if swatchH >= minSwatch then exit for
    end for
    if swatchH < minSwatch then swatchH = minSwatch
    if swatchH > maxSwatch then swatchH = maxSwatch

    hexes = []
    if spool <> invalid
        hexes = SpoolHexes(spool)
    else
        hex = NormalizeHex(StrOf(unclaimed, "hex"))
        if hex <> "" then hexes.Push(hex)
    end if
    ' With a picture: the picture on the left of the band (square, up to 60 % of the width), the
    ' swatch beside it, at least 36 px wide. The band keeps its height, so the text is unchanged.
    swatchX = pad
    swatchW = tw
    if pictureUri <> ""
        gap = 9
        side = swatchH
        if side > Int(tw * 0.6) then side = Int(tw * 0.6)
        if tw - side - gap < 36 then side = tw - gap - 36
        if side >= 36
            poster = g.createChild("Poster")
            poster.uri = pictureUri
            poster.loadDisplayMode = "scaleToFit"
            poster.width = side
            poster.height = swatchH
            poster.translation = [pad, swatchTop]
            swatchX = pad + side + gap
            swatchW = tw - side - gap
        end if
    end if
    AddSwatchBox(g, swatchX, swatchTop, swatchW, swatchH, hexes, fill)
    below.translation = [0, swatchTop + swatchH + swatchGap]
end sub

' The text of a tall tile, top-down from y 0; returns its height.
function TallTileText(parent as object, spool as dynamic, unclaimed as dynamic, pad as integer, tw as integer, big as boolean, lines as object) as integer
    pal = m.pal
    typeMax = 36
    typeMin = 24
    gramsMax = 33
    gramsMin = 24
    meterH = 15
    colorMax = 30
    colorMin = 24
    hexMax = 24
    hexMin = 21
    if big
        typeMax = 45
        typeMin = 30
        gramsMax = 42
        gramsMin = 30
        meterH = 18
        colorMax = 36
        colorMin = 27
        hexMax = 27
        hexMin = 24
    end if
    item = spool
    if item = invalid then item = unclaimed
    y = 0

    kind = FilamentTypeOf(item)
    if kind = "" then kind = "Unknown material"
    t = FitText(parent, kind, pad, y, tw, typeMax, typeMin, true, pal.fg, lines[0])
    y = y + t.height + 6

    if spool <> invalid
        grams = NumOr(spool, "remainingG", -1)
        pct = NumOr(spool, "remainingPct", -1)
        amount = "Amount unknown"
        if grams >= 0 then amount = FormatGrams(grams)
        amountW = tw
        if big and pct >= 0 then amountW = Int(tw * 0.6)
        a = FitText(parent, amount, pad, y, amountW, gramsMax, gramsMin, true, pal.fg, 1)
        if big and pct >= 0 then AddLabel(parent, NumText(ClampNum(pct, 0, 100)) + " %", pad + amountW, y + a.size - 27, tw - amountW, 27, false, pal.fg2, "right")
        y = y + a.height + 6
        if pct >= 0
            AddMeter(parent, pad, y, tw, meterH, pct, MeterColor(pct), pal.sunken)
            y = y + meterH + 15
        end if
    else
        n = FitText(parent, "Not in SPOOLROOM", pad, y, tw, gramsMin, 21, false, pal.muted, 2)
        y = y + n.height + 9
    end if

    colorName = ShownName(StrOf(item, "colorName"), "Unnamed color")
    c = FitText(parent, colorName, pad, y, tw, colorMax, colorMin, true, pal.fg, lines[1])
    y = y + c.height + 3
    hexes = []
    if spool <> invalid
        hexes = SpoolHexes(spool)
    else
        hex = NormalizeHex(StrOf(unclaimed, "hex"))
        if hex <> "" then hexes.Push(hex)
    end if
    ' Multi-color: room for one hex per line, so none is cut.
    hexLines = lines[2]
    if hexLines > hexes.Count() then hexLines = hexes.Count()
    if hexLines < 1 then hexLines = 1
    hexText = FitText(parent, HexListLabel(hexes), pad, y, tw, hexMax, hexMin, false, pal.muted, hexLines)
    y = y + hexText.height

    if big and lines[3] > 0
        y = y + 6
        if spool <> invalid
            ' Brand, code and where the grams come from.
            byline = StrOf(spool, "brand")
            code = StrOf(spool, "code")
            if code <> ""
                if byline <> "" then byline = byline + Sep()
                byline = byline + code
            end if
            if byline <> "" then byline = byline + Sep()
            byline = byline + SourceLabel(StrOf(spool, "source"))
            b = FitText(parent, byline, pad, y, tw, 24, 21, false, pal.muted, lines[3])
            y = y + b.height
        else
            AddLabel(parent, "Add it to track it", pad, y, tw, 24, false, pal.muted)
            y = y + LineHeight(24)
        end if
    end if
    return y
end function

' A short tile (many units on one card): the original strip layout.
sub DrawShortTile(g as object, spool as object, w as integer, pad as integer, big as boolean, fill as string)
    pal = m.pal
    hexes = SpoolHexes(spool)
    colorName = ShownName(StrOf(spool, "colorName"), "Unnamed color")
    kind = FilamentTypeOf(spool)
    brand = StrOf(spool, "brand")
    grams = NumOr(spool, "remainingG", -1)
    pct = NumOr(spool, "remainingPct", -1)

    if big
        swatch = 90
        AddSwatch(g, pad, 57, swatch, hexes, fill)
        tx = pad + swatch + 18
        tw = w - tx - pad
        FitText(g, colorName, tx, 54, tw, 30, 24, true, pal.fg, 1)
        AddLabel(g, HexListLabel(hexes), tx, 93, tw, 26, false, pal.muted)
        FitText(g, kind, tx, 126, tw, 26, 21, false, pal.fg2, 1)
        byline = brand
        code = StrOf(spool, "code")
        if code <> ""
            if byline <> "" then byline = byline + Sep()
            byline = byline + code
        end if
        AddLabel(g, byline, pad, 162, w - 2 * pad, 24, false, pal.muted)
        amount = ""
        if grams >= 0 then amount = FormatGrams(grams)
        if pct >= 0
            if amount <> "" then amount = amount + Sep()
            amount = amount + NumText(ClampNum(pct, 0, 100)) + " %"
        end if
        if amount = "" then amount = "Amount unknown"
        AddLabel(g, amount, pad, 195, Int((w - 2 * pad) * 0.6), 28, true, pal.fg)
        AddLabel(g, SourceLabel(StrOf(spool, "source")), pad + Int((w - 2 * pad) * 0.6), 198, w - 2 * pad - Int((w - 2 * pad) * 0.6), 24, false, pal.muted, "right")
        if pct >= 0 then AddMeter(g, pad, 231, w - 2 * pad, 9, pct, MeterColor(pct), pal.sunken)
        return
    end if

    ' Compact: swatch with type and grams beside it, then color name and hex.
    swatch = 48
    AddSwatch(g, pad, 45, swatch, hexes, fill)
    tx = pad + swatch + 9
    tw = w - tx - pad
    FitText(g, kind, tx, 42, tw, 26, 18, true, pal.fg, 1)
    if grams >= 0 then AddLabel(g, FormatGrams(grams), tx, 75, tw, 24, false, pal.fg2)
    if pct >= 0 then AddMeter(g, tx, 108, tw, 6, pct, MeterColor(pct), pal.sunken)
    FitText(g, colorName, pad, 111, w - 2 * pad, 24, 18, false, pal.fg, 1)
    AddLabel(g, HexListLabel(hexes), pad, 138, w - 2 * pad, 22, false, pal.muted)
end sub

' A read tray without a SPOOLROOM spool (slot.unclaimed), short tile: the AMS's swatch, color
' name and hex, its type, and "Not in SPOOLROOM". No code, no amount: SPOOLROOM doesn't track it.
sub DrawUnclaimed(g as object, unclaimed as object, w as integer, pad as integer, big as boolean, fill as string)
    pal = m.pal
    hexes = []
    hex = NormalizeHex(StrOf(unclaimed, "hex"))
    if hex <> "" then hexes.Push(hex)
    colorName = ShownName(StrOf(unclaimed, "colorName"), "Unnamed color")
    kind = FilamentTypeOf(unclaimed)
    if kind = "" then kind = "Unknown material"

    if big
        swatch = 90
        AddSwatch(g, pad, 57, swatch, hexes, fill)
        tx = pad + swatch + 18
        tw = w - tx - pad
        FitText(g, colorName, tx, 54, tw, 30, 24, true, pal.fg, 1)
        AddLabel(g, HexListLabel(hexes), tx, 93, tw, 26, false, pal.muted)
        FitText(g, kind, tx, 126, tw, 26, 21, false, pal.fg2, 1)
        AddLabel(g, "Not in SPOOLROOM", pad, 162, w - 2 * pad, 24, false, pal.muted)
        AddLabel(g, "Add it to track it", pad, 195, w - 2 * pad, 28, false, pal.muted)
        return
    end if

    swatch = 48
    AddSwatch(g, pad, 45, swatch, hexes, fill)
    tx = pad + swatch + 9
    tw = w - tx - pad
    FitText(g, kind, tx, 42, tw, 26, 18, true, pal.fg, 1)
    AddLabel(g, "Not in SPOOLROOM", tx, 75, tw, 21, false, pal.muted)
    FitText(g, colorName, pad, 111, w - 2 * pad, 24, 18, false, pal.fg, 1)
    AddLabel(g, HexListLabel(hexes), pad, 138, w - 2 * pad, 22, false, pal.muted)
end sub

' --------------------------------------------------------- low stock, alerts ---

' Filament low stock first, then hotends and plates, each tagged with what it is.
function LowStockItems(filament as object, accessories as object) as object
    items = []
    for each item in filament
        if IsObjectValue(item) then items.Push({ accessory: false, data: item })
    end for
    for each item in accessories
        if IsObjectValue(item) then items.Push({ accessory: true, data: item })
    end for
    return items
end function

' One strip of chips: "Maintenance" (overdue red, due soon amber) and "Low stock" (filament
' with its swatch, hotends and plates with a drawn icon), each section with its title and
' "+N more" on the left. One section: up to four chips, as wide as the old low-stock strip.
' Both: three wider chips (two titles take room), maintenance gets two when it has them.
sub DrawAttentionStrip(parent as object, maintenance as object, stock as object, x as dynamic, y as dynamic, w as integer)
    slots = 4
    nm = maintenance.Count()
    ns = stock.Count()
    shownM = nm
    shownS = ns
    if nm > 0 and ns > 0
        slots = 3
        keep = slots - ns
        if keep < 2 then keep = 2
        if shownM > keep then shownM = keep
        if shownS > slots - shownM then shownS = slots - shownM
    else
        if shownM > slots then shownM = slots
        if shownS > slots then shownS = slots
    end if

    sections = 0
    if shownM > 0 then sections = sections + 1
    if shownS > 0 then sections = sections + 1
    titleW = 174
    if sections > 1 then titleW = 186
    gap = 18
    chipW = Int((w - sections * (titleW + gap) - (slots - 1) * gap) / slots)

    cx = x
    if shownM > 0
        cx = DrawStripTitle(parent, "Maintenance", nm - shownM, cx, y, titleW) + gap
        for i = 0 to shownM - 1
            DrawMaintenanceChip(parent, maintenance[i], cx, y, chipW)
            cx = cx + chipW + gap
        end for
    end if
    if shownS > 0
        cx = DrawStripTitle(parent, "Low stock", ns - shownS, cx, y, titleW) + gap
        for i = 0 to shownS - 1
            if stock[i].accessory
                DrawAccessoryChip(parent, stock[i].data, cx, y, chipW)
            else
                DrawLowStockChip(parent, stock[i].data, cx, y, chipW)
            end if
            cx = cx + chipW + gap
        end for
    end if
end sub

' A section title with "+N more" under it; returns its right edge.
function DrawStripTitle(parent as object, title as string, more as integer, x as dynamic, y as dynamic, w as integer) as dynamic
    pal = m.pal
    FitText(parent, title, x, y + 18, w, 28, 21, true, pal.fg2, 1)
    if more > 0 then AddLabel(parent, "+" + NumText(more) + " more", x, y + 54, w, 24, false, pal.muted)
    return x + w
end function

' A job due soon or overdue: a red (overdue) or amber (due soon) edge and state line, the job in
' bold, what it is for below.
sub DrawMaintenanceChip(parent as object, item as dynamic, x as dynamic, y as dynamic, w as integer)
    pal = m.pal
    accent = pal.warning
    fill = pal.warningBg
    if LCase(StrOf(item, "state")) = "overdue"
        accent = pal.danger
        fill = pal.dangerBg
    end if
    chipH = 96
    AddPanel(parent, x, y, w, chipH, fill, pal.line)
    AddRect(parent, x, y, 9, chipH, accent)
    tx = x + 27
    tw = w - 27 - 15
    FitText(parent, ShownName(StrOf(item, "title"), "Maintenance job"), tx, y + 9, tw, 26, 21, true, pal.fg, 1)
    AddLabel(parent, MaintenanceStatusText(item), tx, y + 39, tw, 24, true, accent)
    AddLabel(parent, StrOf(item, "target"), tx, y + 66, tw, 23, false, pal.fg2)
end sub

sub DrawLowStockChip(parent as object, item as dynamic, x as dynamic, y as dynamic, w as integer)
    pal = m.pal
    chipH = 96
    AddPanel(parent, x, y, w, chipH, pal.surface, pal.line)
    hexes = []
    hex = NormalizeHex(StrOf(item, "hex"))
    if hex <> "" then hexes.Push(hex)
    AddSwatch(parent, x + 15, y + 18, 60, hexes, pal.surface)
    tx = x + 93
    tw = w - 93 - 15
    colorName = ShownName(StrOf(item, "colorName"), "Unnamed color")
    AddLabel(parent, colorName, tx, y + 9, tw, 26, true, pal.fg)
    product = StrOf(item, "productName")
    if product = "" then product = FilamentTypeOf(item)
    AddLabel(parent, product, tx, y + 39, tw, 23, false, pal.fg2)
    spoolsLeft = RoundInt(NumOr(item, "spoolsLeft", 0))
    stock = NumText(spoolsLeft) + " spools left"
    if spoolsLeft = 0 then stock = "none left"
    if spoolsLeft = 1 then stock = "1 spool left"
    grams = NumOr(item, "totalRemainingG", -1)
    if grams >= 0 and spoolsLeft > 0 then stock = stock + ", " + FormatGrams(grams)
    AddLabel(parent, HexListLabel(hexes) + Sep() + stock, tx, y + 66, tw, 23, false, pal.muted)
end sub

' A hotend or plate below its reorder minimum: a drawn icon where filament has its swatch.
sub DrawAccessoryChip(parent as object, item as dynamic, x as dynamic, y as dynamic, w as integer)
    pal = m.pal
    chipH = 96
    AddPanel(parent, x, y, w, chipH, pal.surface, pal.line)
    kind = LCase(StrOf(item, "kind"))
    DrawAccessoryIcon(parent, kind, x + 15, y + 18)
    tx = x + 93
    tw = w - 93 - 15
    ' A long spec ("0.4 mm hardened steel hotend") takes two lines instead of the kind line.
    t = FitText(parent, ShownName(StrOf(item, "title"), AccessoryKindLabel(kind)), tx, y + 9, tw, 26, 21, true, pal.fg, 2)
    if t.lines > 1
        t.label.translation = [tx, y + 6]
    else
        AddLabel(parent, AccessoryKindLabel(kind), tx, y + 39, tw, 23, false, pal.fg2)
    end if
    AddLabel(parent, AccessoryStockText(item), tx, y + 66, tw, 23, false, pal.muted)
end sub

' 60x60, in the swatch's place: a nozzle (block, body, tip) or a plate seen edge-on.
sub DrawAccessoryIcon(parent as object, kind as string, x as dynamic, y as dynamic)
    pal = m.pal
    AddRect(parent, x, y, 60, 60, pal.raised)
    if kind = "hotend"
        AddRect(parent, x + 12, y + 9, 36, 21, pal.muted)
        AddRect(parent, x + 21, y + 30, 18, 12, pal.fg2)
        AddRect(parent, x + 26, y + 42, 8, 9, pal.hotendText)
    else
        AddRect(parent, x + 6, y + 21, 48, 9, pal.fg2)
        AddRect(parent, x + 6, y + 30, 48, 6, pal.muted)
        AddRect(parent, x + 12, y + 39, 36, 3, pal.line)
    end if
end sub

sub DrawAlerts(parent as object, alerts as object, x as dynamic, y as dynamic, w as integer)
    pal = m.pal
    n = alerts.Count()
    if n > 2 then n = 2
    gap = 18
    alertW = Int((w - (n - 1) * gap) / n)
    for i = 0 to n - 1
        alert = alerts[i]
        kind = StrOf(alert, "kind")
        fill = pal.raised
        textColor = pal.fg2
        if kind = "warning"
            fill = pal.warningBg
            textColor = pal.warning
        else if kind = "error"
            fill = pal.dangerBg
            textColor = pal.danger
        end if
        ax = x + i * (alertW + gap)
        AddRect(parent, ax, y, alertW, 45, fill)
        AddLabel(parent, StrOf(alert, "message"), ax + 18, y + 8, alertW - 36, 26, false, textColor)
    end for
end sub
