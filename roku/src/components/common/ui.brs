' Drawing helpers for the views (render thread).
'
' SPOOLROOM's own quiet dark look, taken from the web app's dark palette
' (src/app/globals.css): neutral zinc surfaces so filament colors read true,
' one hot-end orange accent. Sizes are for a 1920x1080 UI (manifest
' ui_resolutions=fhd) and mostly multiples of 3, which Roku recommends so the
' 2/3 scale to 720p lands on whole pixels.

function Palette() as object
    return {
        canvas: "0x0F0F11FF",
        surface: "0x17171AFF",
        raised: "0x1E1E22FF",
        sunken: "0x121214FF",
        line: "0x2A2A2FFF",
        fg: "0xF4F4F5FF",
        fg2: "0xD4D4D8FF",
        muted: "0xA1A1AAFF",
        hotend: "0xCC4A12FF",
        hotendText: "0xFB8C4EFF",
        onHotend: "0xFFFFFFFF",
        success: "0x4ADE80FF",
        successBg: "0x14301FFF",
        warning: "0xFBBF24FF",
        warningBg: "0x33280DFF",
        danger: "0xF87171FF",
        dangerBg: "0x3A1717FF",
        swatchRing: "0x7A7A82FF",
        unknownA: "0x2C2C31FF",
        unknownB: "0x3F3F46FF"
    }
end function

' The bundled CJK font (roku/scripts/subset-font.mjs): only for text the system font can't
' draw (ScreenText().cjk). A character the subset lacks shows as U+3013 (the geta mark, the
' usual stand-in for a missing CJK character), never as a box.
function CjkFontUri() as string
    return "pkg:/fonts/SpoolroomCJK-Regular.otf"
end function

sub SetLabelFont(label as object, cjk as boolean, bold as boolean, size as integer)
    if cjk
        font = CreateObject("roSGNode", "Font")
        font.uri = CjkFontUri()
        font.size = size
        font.fallbackGlyph = "u3013"
        label.font = font
        return
    end if
    if bold
        label.font = "font:MediumBoldSystemFont"
    else
        label.font = "font:MediumSystemFont"
    end if
    label.font.size = size
end sub

' Height of one line of text at a font size (Label's default line spacing, rounded up).
function LineHeight(size as integer) as integer
    return Int(size * 1.25 + 0.99)
end function

' A one-line label. With a width it is cut with "..." instead of overflowing.
' Any text may come from the server: ScreenText picks the font and leaves out what can't be drawn.
function AddLabel(parent as object, text as string, x as dynamic, y as dynamic, width as dynamic, size as integer, bold as boolean, color as string, align = "left" as string) as object
    shown = ScreenText(text)
    label = parent.createChild("Label")
    SetLabelFont(label, shown.cjk, bold, size)
    label.color = color
    label.translation = [x, y]
    if width > 0
        label.width = width
        label.horizAlign = align
        label.wrap = false
    end if
    label.text = shown.text
    return label
end function

' A wrapping label limited to maxLines.
function AddTextBlock(parent as object, text as string, x as dynamic, y as dynamic, width as dynamic, size as integer, maxLines as integer, color as string, align = "left" as string) as object
    shown = ScreenText(text)
    label = parent.createChild("Label")
    SetLabelFont(label, shown.cjk, false, size)
    label.color = color
    label.translation = [x, y]
    label.width = width
    label.horizAlign = align
    label.wrap = true
    label.maxLines = maxLines
    label.text = shown.text
    return label
end function

' Shrink-to-fit text: the largest size from maxSize down to minSize (steps of 3) at which it fits
' one line of width; if even minSize doesn't fit, it wraps onto up to maxLines lines at minSize
' (and only text longer than that gets "..."). Measures with boundingRect() on the device, else
' estimates. Returns { label, size, lines, height } so the caller can place what comes below.
function FitText(parent as object, text as string, x as dynamic, y as dynamic, width as integer, maxSize as integer, minSize as integer, bold as boolean, color as string, maxLines = 2 as integer, align = "left" as string) as object
    shown = ScreenText(text)
    label = parent.createChild("Label")
    SetLabelFont(label, shown.cjk, bold, maxSize)
    label.color = color
    label.translation = [x, y]
    label.text = shown.text
    measured = 0.0
    rect = label.boundingRect()
    if IsObjectValue(rect) then measured = NumOr(rect, "width", 0)
    if measured <= 0 then measured = EstimateTextWidth(shown.text, maxSize, bold)
    size = maxSize
    while size > minSize and measured * size / maxSize > width
        size = size - 3
    end while
    if size < minSize then size = minSize
    label.font.size = size
    label.width = width
    label.horizAlign = align
    lines = 1
    if measured * size / maxSize > width and maxLines > 1
        lines = maxLines
        label.wrap = true
        label.maxLines = maxLines
    else
        label.wrap = false
    end if
    return { label: label, size: size, lines: lines, height: lines * LineHeight(size) }
end function

function AddRect(parent as object, x as dynamic, y as dynamic, width as dynamic, height as dynamic, color as string) as object
    rect = parent.createChild("Rectangle")
    rect.translation = [x, y]
    rect.width = width
    rect.height = height
    rect.color = color
    return rect
end function

' A panel: hairline border around a filled box.
function AddPanel(parent as object, x as dynamic, y as dynamic, width as dynamic, height as dynamic, fill as string, border as string, borderWidth = 3 as integer) as object
    AddRect(parent, x, y, width, height, border)
    return AddRect(parent, x + borderWidth, y + borderWidth, width - 2 * borderWidth, height - 2 * borderWidth, fill)
end function

' A horizontal meter (progress, grams left). pct is 0..100.
sub AddMeter(parent as object, x as dynamic, y as dynamic, width as dynamic, height as dynamic, pct as dynamic, fillColor as string, trackColor as string)
    AddRect(parent, x, y, width, height, trackColor)
    p = ClampNum(pct, 0, 100)
    fillWidth = Int(width * p / 100)
    if fillWidth > 0 then AddRect(parent, x, y, fillWidth, height, fillColor)
end sub

' Filament swatch: solid fill on a neutral two-part ring, like the web app's swatch.
'   outer 3 px mid-grey hairline (bounds white and black fills),
'   3 px gap in the background color (bounds mid-grey fills),
'   then the fill: the exact hex as a plain Rectangle color, fully opaque.
' Nothing is blended, blurred, tinted or made translucent. Multi-color filament is
' split into equal hard-edged stripes. An unknown color gets a neutral checker that
' can't be mistaken for a real fill (never a guessed color).
' SceneGraph has no circle primitive short of image blending, so the TV uses square chips.
sub AddSwatch(parent as object, x as dynamic, y as dynamic, size as integer, hexes as object, background as string)
    AddSwatchBox(parent, x, y, size, size, hexes, background)
end sub

' The same swatch as a wide chip (the tall slot tiles use a band across the tile).
sub AddSwatchBox(parent as object, x as dynamic, y as dynamic, width as integer, height as integer, hexes as object, background as string)
    pal = Palette()
    AddRect(parent, x, y, width, height, pal.swatchRing)
    AddRect(parent, x + 3, y + 3, width - 6, height - 6, background)
    innerW = width - 12
    innerH = height - 12
    ix = x + 6
    iy = y + 6
    n = hexes.Count()
    if n = 0
        rows = 4
        cols = RoundInt(4 * innerW / innerH)
        if cols < 4 then cols = 4
        cellW = innerW / cols
        cellH = innerH / rows
        for row = 0 to rows - 1
            for col = 0 to cols - 1
                color = pal.unknownB
                if (row + col) mod 2 = 0 then color = pal.unknownA
                AddRect(parent, ix + Int(col * cellW), iy + Int(row * cellH), Int((col + 1) * cellW) - Int(col * cellW), Int((row + 1) * cellH) - Int(row * cellH), color)
            end for
        end for
        return
    end if
    for i = 0 to n - 1
        x0 = Int(i * innerW / n)
        x1 = Int((i + 1) * innerW / n)
        AddRect(parent, ix + x0, iy, x1 - x0, innerH, HexToSgColor(hexes[i]))
    end for
end sub

sub RemoveAllChildren(node as object)
    count = node.getChildCount()
    if count > 0 then node.removeChildrenIndex(count, 0)
end sub
