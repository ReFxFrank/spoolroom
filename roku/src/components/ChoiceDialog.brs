' ChoiceDialog: set title and message, then choices; the dialog builds itself.
' The opener focuses findNode("list") once the dialog is in the scene.

sub init()
    m.pal = Palette()
    m.list = invalid
end sub

sub onChoices()
    RemoveAllChildren(m.top)
    choices = m.top.choices
    n = choices.Count()
    pal = m.pal

    width = 960
    height = 288 + n * 78
    x = (1920 - width) / 2
    y = Int((1080 - height) / 2)

    AddRect(m.top, 0, 0, 1920, 1080, pal.canvas)
    AddPanel(m.top, x, y, width, height, pal.surface, pal.line)
    AddLabel(m.top, m.top.title, x + 48, y + 45, width - 96, 44, true, pal.fg)
    AddTextBlock(m.top, m.top.message, x + 48, y + 108, width - 96, 30, 3, pal.fg2)

    content = CreateObject("roSGNode", "ContentNode")
    for each choice in choices
        item = content.createChild("ContentNode")
        item.title = choice
    end for

    m.list = m.top.createChild("LabelList")
    m.list.id = "list"
    m.list.translation = [x + 48, y + 228]
    m.list.itemSize = [width - 96, 72]
    m.list.itemSpacing = [0, 6]
    m.list.numRows = n
    m.list.vertFocusAnimationStyle = "floatingFocus"
    m.list.color = pal.fg
    m.list.focusedColor = pal.onHotend
    m.list.focusBitmapBlendColor = pal.hotend
    m.list.font = "font:MediumSystemFont"
    m.list.font.size = 33
    m.list.focusedFont = "font:MediumBoldSystemFont"
    m.list.focusedFont.size = 33
    m.list.content = content
    m.list.observeField("itemSelected", "onItemSelected")
end sub

sub onItemSelected()
    m.top.result = m.list.itemSelected
end sub

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return true
    if key = "back"
        m.top.result = -1
    end if
    ' Keep every other key inside the dialog.
    return true
end function
